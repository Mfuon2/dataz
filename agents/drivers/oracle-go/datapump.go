package main

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"strconv"
	"strings"
	"sync"
	"time"
)

// datapumpEntry holds all state for one Data Pump job (one job per session at a time,
// matching legacyJob's single-job rule).
//
// Concurrency model (the key point of this file): once startDatapump returns, the pinned connection
// (conn) is used only by the background poll goroutine. RPC handlers only read the snapshot and set flags
// under mu and never touch the connection, so *sql.Conn's
// no-concurrent-use rule holds without a connection-level lock.
type datapumpEntry struct {
	mu         sync.Mutex
	request    datapumpStartRequest
	jobName    string
	logFile    string
	state      string // running | succeeded | failed | cancelled | lease_expired
	reason     string
	vendorCode *int
	conn       *sql.Conn // dedicated connection: the DBMS_DATAPUMP handle is bound to the session
	handle     float64  // Data Pump job handle (the number OPEN returns)
	snapshot   *datapumpStatusValues
	startedAt  time.Time
	// leaseDeadline is renewed by every status RPC; the poll loop checks it each iteration
	// and runs STOP_JOB once it expires (so a host crash does not orphan the job).
	leaseDeadline time.Time
	stopRequested bool // cancel flag: the stop RPC only sets it; the poll loop runs STOP_JOB
	// finishedAt records when the entry became terminal. Cleanup only removes entries that are terminal and past retention;
	// otherwise a just-finished job would be removed by the next start's cleanup and the frontend poll would get
	// session_unavailable although the job succeeded.
	finishedAt time.Time
	pollCancel context.CancelFunc
	done          chan struct{} // closed when the poll loop exits
}

// Package-level vars rather than consts so tests can override them:
// tests set the lease to 50ms and the poll wait to 0 instead of waiting 120 seconds.
var (
	datapumpLeaseDuration = 120 * time.Second
	// GET_STATUS timeout is bound to 0: return the current status immediately. A non-zero value returns
	// an empty status object when nothing changed (percent stays NULL and the UI sticks at 0%).
	datapumpStatusTimeoutSec = 0
	// Poll pacing: the server no longer waits, so this sleep sets the rate.
	datapumpIdlePollDelay = 750 * time.Millisecond
)

// Result of oracle_datapump_start.
type datapumpStartResult struct {
	OperationID string            `json:"operationId"`
	JobName     string            `json:"jobName,omitempty"`
	State       string            `json:"state"`
	Reason      string            `json:"reason,omitempty"`
	VendorCode  *int              `json:"vendorCode,omitempty"`
	Context     map[string]string `json:"context,omitempty"` // preflight failure context (which directory, which role is missing)
}

// Result of oracle_datapump_status.
type datapumpStatusResult struct {
	OperationID string  `json:"operationId"`
	State       string  `json:"state"`
	Reason      string  `json:"reason,omitempty"`
	VendorCode  *int    `json:"vendorCode,omitempty"`
	JobName     string  `json:"jobName,omitempty"`
	JobState    string  `json:"jobState,omitempty"`
	Percent     float64 `json:"percent"`
	PhaseCode   float64 `json:"phaseCode"`
	ErrorText   string  `json:"errorText,omitempty"`
	ErrorCount  float64 `json:"errorCount"`
	ElapsedMs   int64   `json:"elapsedMs"`
}

// terminalLocked reports whether the entry is terminal. The Locked suffix means the caller must already hold
// mu (a naming convention in this codebase).
func (e *datapumpEntry) terminalLocked() bool {
	switch e.state {
	case "succeeded", "failed", "cancelled", "lease_expired":
		return true
	default:
		return false
	}
}

// statusLocked returns a snapshot of the current state; mu must be held.
func (e *datapumpEntry) statusLocked() datapumpStatusResult {
	result := datapumpStatusResult{
		OperationID: e.request.OperationID,
		State:       e.state,
		Reason:      e.reason,
		VendorCode:  e.vendorCode,
		JobName:     e.jobName,
		ElapsedMs:   time.Since(e.startedAt).Milliseconds(),
	}
	if e.snapshot != nil {
		result.JobState = e.snapshot.JobState
		result.Percent = e.snapshot.Percent
		result.PhaseCode = e.snapshot.PhaseCode
		result.ErrorText = e.snapshot.ErrorText
		result.ErrorCount = e.snapshot.ErrorCount
	}
	return result
}

// startDatapump: validate → preflight → OPEN start block → launch the poll goroutine.
// Idempotent: retrying the same operationId returns the current state instead of starting a second job.
func (s *server) startDatapump(request datapumpStartRequest) datapumpStartResult {
	if reason, field := request.validate(); reason != "" {
		return datapumpStartResult{OperationID: request.OperationID, State: "failed", Reason: reason, Context: map[string]string{"field": field}}
	}
	s.datapumpMu.Lock()
	// Idempotent: a retry with the same operationId returns the current state.
	if existing, ok := s.datapumps[request.OperationID]; ok {
		existing.mu.Lock()
		s.datapumpMu.Unlock()
		state, reason, vendorCode, jobName := existing.state, existing.reason, existing.vendorCode, existing.jobName
		existing.mu.Unlock()
		return datapumpStartResult{OperationID: request.OperationID, JobName: jobName, State: state, Reason: reason, VendorCode: vendorCode}
	}
	// Lazy cleanup: only remove entries that are terminal and past retention. Just-finished jobs must stay,
	// or a frontend still polling the old job would get session_unavailable although it succeeded.
	for id, e := range s.datapumps {
		e.mu.Lock()
		expired := e.terminalLocked() && !e.finishedAt.IsZero() && time.Since(e.finishedAt) > datapumpEntryRetention
		e.mu.Unlock()
		if expired {
			delete(s.datapumps, id)
		}
	}
	s.datapumpMu.Unlock()
	db, err := s.requireDB()
	if err != nil {
		return datapumpStartResult{OperationID: request.OperationID, State: "failed", Reason: "datapump_connection_missing"}
	}
	conn, err := db.Conn(context.Background()) // take a dedicated connection from the pool
	if err != nil {
		return datapumpStartResult{OperationID: request.OperationID, State: "failed", Reason: "datapump_session_open_failed"}
	}
	entry := &datapumpEntry{
		request:       request,
		state:         "running",
		conn:          conn,
		startedAt:     time.Now(),
		leaseDeadline: time.Now().Add(datapumpLeaseDuration),
		done:          make(chan struct{}),
	}
	// fail is the single failure exit: discard the connection and return the reason code, ORA code and the database's own text.
	// The original error text must be passed through, otherwise troubleshooting is guesswork.
	fail := func(reason string, cause error, ctx map[string]string) datapumpStartResult {
		entry.discardConnection()
		if cause != nil && ctx != nil {
			if text := strings.TrimSpace(cause.Error()); text != "" {
				context := map[string]string{}
				for key, value := range ctx {
					context[key] = value
				}
				context["error"] = text
				ctx = context
			}
		}
		return datapumpStartResult{OperationID: request.OperationID, State: "failed", Reason: reason, VendorCode: oracleVendorCode(cause), Context: ctx}
	}
	if reason, ctx := s.datapumpPreflight(conn, request); reason != "" {
		return fail(reason, nil, ctx)
	}
	entry.jobName = datapumpJobName(request)
	entry.logFile = request.LogFile
	if entry.logFile == "" {
		entry.logFile = defaultDatapumpLogFile(request.DumpFile)
	}
	script := buildDatapumpOpenScript(request, entry.logFile)
	if _, err = conn.ExecContext(context.Background(), script.SQL, script.bindArgs(&entry.handle, usesOCIProfile(s.params))...); err != nil {
		// Include ADD_FILE's actual inputs (file and directory names); errors such as ORA-39001
		// ("invalid argument value") can only be diagnosed with the values themselves.
		return fail("datapump_start_failed", err, map[string]string{
			"jobName":   entry.jobName,
			"directory": request.Directory,
			"dumpfile":  request.DumpFile,
			"logfile":   entry.logFile,
		})
	}
	pollCtx, cancel := context.WithCancel(context.Background())
	entry.pollCancel = cancel
	s.datapumpMu.Lock()
	s.datapumps[request.OperationID] = entry
	s.datapumpMu.Unlock()
	// Run poll in a new goroutine; this function returns immediately.
	go entry.poll(pollCtx, usesOCIProfile(s.params))
	return datapumpStartResult{OperationID: request.OperationID, JobName: entry.jobName, State: entry.state}
}

// datapumpPreflight runs the preflight checks from plan §3.2.1 on the dedicated connection and
// returns a precise reason code plus context values (the host uses them to render an actionable error).
func (s *server) datapumpPreflight(conn *sql.Conn, request datapumpStartRequest) (string, map[string]string) {
	var sessionUser string
	if err := conn.QueryRowContext(context.Background(), datapumpPreflightUserSQL).Scan(&sessionUser); err != nil {
		return "datapump_preflight_user_unavailable", nil
	}
	var version string
	if err := conn.QueryRowContext(context.Background(), datapumpPreflightVersionSQL).Scan(&version); err != nil {
		return "datapump_preflight_version_unavailable", nil
	}
	if major, err := strconv.Atoi(strings.SplitN(version, ".", 2)[0]); err != nil || major < 11 {
		return "datapump_preflight_version_unsupported", map[string]string{"version": version}
	}
	var dirPath string
	err := conn.QueryRowContext(context.Background(), datapumpPreflightDirectorySQL, sql.Named("directory", request.Directory)).Scan(&dirPath)
	if err == sql.ErrNoRows { // the directory object does not exist
		return "datapump_preflight_directory_missing", map[string]string{"directory": request.Directory}
	}
	if err != nil {
		return "datapump_preflight_directory_unavailable", map[string]string{"directory": request.Directory}
	}
	// The write probe applies to every connection (SYSDBA included): with an unwritable path ADD_FILE
	// only raises a misleading ORA-39001, so report the real cause here.
	if _, err := conn.ExecContext(context.Background(), datapumpPreflightProbeWriteSQL, sql.Named("directory", request.Directory)); err != nil {
		return "datapump_preflight_directory_not_writable", map[string]string{
			"directory": request.Directory,
			"path":      dirPath,
			"error":     strings.TrimSpace(err.Error()),
		}
	}
	// SYSDBA privileges come from the password file identity, not grants (the data dictionary has no
	// "GRANT ... TO SYS"), and execution bypasses all privilege checks, so privilege checks
	// are skipped or they would always misfire. Only normal connections check directory privileges and cross-schema roles.
	if s.params.SysDBA {
		return "", nil
	}
	var privCount int
	if err = conn.QueryRowContext(context.Background(), datapumpPreflightDirectoryPrivSQL, sql.Named("directory", request.Directory)).Scan(&privCount); err != nil {
		return "datapump_preflight_directory_unavailable", map[string]string{"directory": request.Directory}
	}
	if privCount < 2 { // needs both READ and WRITE (direct, via PUBLIC or via a role)
		return "datapump_preflight_directory_no_privilege", map[string]string{"directory": request.Directory, "path": dirPath, "user": sessionUser}
	}
	// Cross-schema work (exporting/importing another user's schema) needs the matching full role;
	// table mode relies on normal object privileges and skips this check.
	if request.Mode == datapumpModeSchema && !s.datapumpSchemasAllOwn(conn, request, sessionUser) {
		return "datapump_preflight_cross_schema_denied", map[string]string{"user": sessionUser, "role": datapumpNeededRole(request.Kind)}
	}
	return "", nil
}

func datapumpNeededRole(kind string) string {
	if kind == datapumpKindImport {
		return "IMP_FULL_DATABASE"
	}
	return "EXP_FULL_DATABASE"
}

// datapumpSchemasAllOwn reports whether the current user owns every requested schema;
// if not, it checks for the full role matching the operation type.
func (s *server) datapumpSchemasAllOwn(conn *sql.Conn, request datapumpStartRequest, sessionUser string) bool {
	needed := false
	for _, schema := range request.Schemas {
		if !strings.EqualFold(schema, sessionUser) { // EqualFold ≈ equalsIgnoreCase
			needed = true
			break
		}
	}
	if !needed {
		return true
	}
	roleSQL := datapumpPreflightExportRoleSQL
	if request.Kind == datapumpKindImport {
		roleSQL = datapumpPreflightImportRoleSQL
	}
	var roleCount int
	if err := conn.QueryRowContext(context.Background(), roleSQL).Scan(&roleCount); err != nil || roleCount == 0 {
		return false
	}
	return true
}

// poll is the heart of the engine (the poll loop and sole user of the pinned connection).
// Each round: check the stop flag → check the lease → run GET_STATUS once (the server blocks up to N seconds
// waiting for a change, which doubles as the poll wait). Terminal states: COMPLETED → succeeded;
// COMPLETED WITH ERRORS → failed; STOPPED → cancelled.
func (e *datapumpEntry) poll(ctx context.Context, oci bool) {
	defer close(e.done) // close done on exit to notify all waiters
	script, bindArgs := buildDatapumpStatusScript(datapumpStatusTimeoutSec)
	for {
		e.mu.Lock()
		if e.stopRequested {
			e.mu.Unlock()
			e.stopJob(ctx, oci, "cancelled", "datapump_canceled")
			return
		}
		if time.Now().After(e.leaseDeadline) && !e.terminalLocked() {
			e.mu.Unlock()
			e.stopJob(ctx, oci, "lease_expired", "datapump_lease_expired")
			return
		}
		conn, handle, terminal := e.conn, e.handle, e.terminalLocked()
		e.mu.Unlock() // the lock only guards state; slow database calls must run outside it
		if terminal {
			return
		}
		values := &datapumpStatusValues{}
		_, err := conn.ExecContext(ctx, script, bindArgs(values, handle, oci)...)
		time.Sleep(datapumpPollDelay())
		if err != nil {
			// A cancelled ctx means shutdown wants us out; the connection may be dead, so discard it without cleanup.
			if ctx.Err() != nil {
				e.finish("failed", "datapump_session_closed", nil, oci, false)
				return
			}
			reason := "datapump_status_failed"
			if code := oracleVendorCode(err); code != nil && *code == 31626 {
				// ORA-31626 (invalid handle) most often means the job finished normally: Data Pump
				// drops its master table on completion, invalidating the handle. Check the jobs view to tell
				// "finished and cleaned up" (row gone) from "really lost" (row still there).
				if e.finishedJobState(ctx) == "" {
					e.finish("succeeded", "", nil, oci, false)
					return
				}
				reason = "datapump_job_lost" // row still there: the job was interfered with externally or left behind
			}
			e.finish("failed", reason, err, oci, false)
			return
		}
		if terminalState, reason := datapumpTerminalState(values.JobState); terminalState != "" {
			// COMPLETED with errors → escalate to failed (GET_STATUS's job_state
			// sometimes says just "COMPLETED", with the errors only in the error list).
			if terminalState == "succeeded" && values.ErrorCount > 0 {
				terminalState = "failed"
				reason = "datapump_completed_with_errors"
			}
			e.mu.Lock()
			e.snapshot = values
			e.mu.Unlock()
			if terminalState == "failed" && reason == "" {
				reason = "datapump_completed_with_errors"
			}
			e.finish(terminalState, reason, nil, oci, true) // detach=true: a normal finish detaches
			return
		}
		e.mu.Lock()
		e.snapshot = values // refresh the snapshot for the status RPC
		e.mu.Unlock()
	}
}

// datapumpPollDelay returns this round's sleep: 750ms in production; tests can override it to milliseconds.
func datapumpPollDelay() time.Duration { return datapumpIdlePollDelay }

// finishedJobState queries the job's final state: "" means the job row is gone
// (clean finish, master table dropped); otherwise it returns the state text (e.g. NOT RUNNING).
func (e *datapumpEntry) finishedJobState(ctx context.Context) string {
	e.mu.Lock()
	conn, job := e.conn, e.jobName
	e.mu.Unlock()
	if conn == nil || job == "" {
		return "unknown"
	}
	var state string
	err := conn.QueryRowContext(ctx,
		"SELECT STATE FROM SYS.USER_DATAPUMP_JOBS WHERE JOB_NAME = UPPER(:job)",
		sql.Named("job", job)).Scan(&state)
	if err == sql.ErrNoRows {
		return ""
	}
	if err != nil {
		return "unknown"
	}
	return state
}

// datapumpTerminalState maps job_state to an engine state (empty = still running).
func datapumpTerminalState(jobState string) (state, reason string) {
	switch jobState {
	case "COMPLETED":
		return "succeeded", ""
	case "COMPLETED WITH ERRORS":
		return "failed", "datapump_completed_with_errors"
	case "STOPPED":
		return "cancelled", "datapump_stopped_externally" // stopped manually by a DBA
	default:
		return "", ""
	}
}

// stopJob runs STOP_JOB and finishes up. ORA-31626 (job already gone) counts as normal:
// a user cancel racing the job's own completion is common and must not report an error.
func (e *datapumpEntry) stopJob(ctx context.Context, oci bool, state, reason string) {
	e.mu.Lock()
	conn, handle := e.conn, e.handle
	e.mu.Unlock()
	if conn == nil {
		e.finish(state, reason, nil, oci, false)
		return
	}
	if _, err := conn.ExecContext(ctx, datapumpStopScript, sql.Named("handle", handle)); err != nil {
		if code := oracleVendorCode(err); code == nil || *code != 31626 {
			e.finish(state, reason, err, oci, false)
			return
		}
	}
	e.finish(state, reason, nil, oci, false)
}

// finish is the single wrap-up: record the terminal state → (optionally) DETACH → close the pinned connection.
// It does nothing if already terminal (no double finish).
func (e *datapumpEntry) finish(state, reason string, cause error, oci, detach bool) {
	e.mu.Lock()
	if e.terminalLocked() {
		e.mu.Unlock()
		return
	}
	e.state, e.reason = state, reason
	e.finishedAt = time.Now()
	e.vendorCode = oracleVendorCode(cause)
	conn, handle := e.conn, e.handle
	e.conn = nil
	e.mu.Unlock()
	if conn == nil {
		return
	}
	if detach && handle != 0 {
		_, _ = conn.ExecContext(context.Background(), datapumpDetachScript, sql.Named("handle", handle))
	}
	_ = conn.Close()
}

// discardConnection drops the connection without any server call (used on start failure),
// like legacyJobSession.discardConnection.
func (e *datapumpEntry) discardConnection() {
	e.mu.Lock()
	conn := e.conn
	e.conn = nil
	e.mu.Unlock()
	if conn != nil {
		_ = conn.Raw(func(any) error { return driver.ErrBadConn }) // mark the connection as not reusable
		_ = conn.Close()
	}
}

// datapumpStatusResultFor implements the status RPC: renew the lease and return the snapshot.
func (s *server) datapumpStatusResultFor(operationID string) datapumpStatusResult {
	s.datapumpMu.Lock()
	entry, ok := s.datapumps[operationID]
	s.datapumpMu.Unlock()
	if !ok {
		return datapumpStatusResult{OperationID: operationID, State: "failed", Reason: "datapump_session_unavailable"}
	}
	entry.mu.Lock()
	defer entry.mu.Unlock()
	if !entry.terminalLocked() {
		entry.leaseDeadline = time.Now().Add(datapumpLeaseDuration)
	}
	return entry.statusLocked()
}

// stopDatapump implements the stop RPC: set the flag and wait for the poll loop to do the work.
func (s *server) stopDatapump(operationID string) datapumpStatusResult {
	s.datapumpMu.Lock()
	entry, ok := s.datapumps[operationID]
	s.datapumpMu.Unlock()
	if !ok {
		return datapumpStatusResult{OperationID: operationID, State: "failed", Reason: "datapump_session_unavailable"}
	}
	entry.mu.Lock()
	if !entry.terminalLocked() {
		entry.stopRequested = true
	}
	result := entry.statusLocked()
	entry.mu.Unlock()
	if result.State == "cancelled" {
		return result
	}
	// Wait for the poll loop to exit, for at most datapumpStopWait
	// (worst case = one blocking GET_STATUS call).
	select {
	case <-entry.done:
	case <-time.After(datapumpStopWait):
	}
	return s.datapumpStatusResultFor(operationID)
}

// datapumpEntryRetention is how long terminal entries are kept: long enough for the frontend to finish its last polls
// and the user to see the result, without letting the map grow forever.
const datapumpEntryRetention = 10 * time.Minute

// datapumpStopWait caps how long the stop RPC waits for the poll loop to finish STOP_JOB.
var datapumpStopWait = 10 * time.Second

// closeDatapump is the session close path: stop the running job → wait for the poll loop (force on timeout) → remove the entry.
func (s *server) closeDatapump() {
	s.datapumpMu.Lock()
	pending := s.datapumps
	s.datapumps = make(map[string]*datapumpEntry)
	s.datapumpMu.Unlock()
	for _, entry := range pending {
		entry.mu.Lock()
		stopped := entry.terminalLocked()
		if !stopped {
			entry.stopRequested = true
		}
		entry.mu.Unlock()
		if !stopped {
			select {
			case <-entry.done:
			case <-time.After(datapumpStopWait): // soft wait timed out → cancel ctx to interrupt a blocked GET_STATUS
				if entry.pollCancel != nil {
					entry.pollCancel()
				}
				select {
				case <-entry.done:
				case <-time.After(2 * time.Second):
				}
			}
		}
	}
}
