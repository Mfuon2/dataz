// Every string literal sent to the database (PL/SQL blocks and the -- comments
// inside them) must stay in English: the repository guard test
// TestPLDebugUserFacingStringsAreEnglish forbids CJK in user-visible diagnostics.

package main

import (
	"database/sql"
	"fmt"
	"strings"

	go_ora "github.com/sijms/go-ora/v2"
)

// OUT bind adapters for both drivers (same approach as native_jobs.go):
// the two drivers register OUT parameters (written by the database) differently:
// thin connections (go-ora) declare a buffer size, OCI connections (godror) use standard sql.Out.
// dest is a pointer the driver fills with the returned value after execution.
func datapumpNumberOut(dest *float64, oci bool) any {
	if oci {
		return sql.Out{Dest: dest}
	}
	return go_ora.Out{Dest: dest}
}

func datapumpStringOut(dest *string, size int, oci bool) any {
	if oci {
		return sql.Out{Dest: dest}
	}
	return go_ora.Out{Dest: dest, Size: size}
}

// datapumpSQLLiteral renders a validated identifier as an SQL string literal (with '' escaping).
// METADATA_FILTER's value is SQL expression text that cannot be a bind parameter, so it is concatenated;
// validation already rejects quotes, but this still escapes them (defence in depth against injection).
func datapumpSQLLiteral(value string) string {
	return "'" + strings.ReplaceAll(value, "'", "''") + "'"
}

// datapumpNameListExpr joins names into an IN ('A','B') expression.
func datapumpNameListExpr(values []string) string {
	literals := make([]string, len(values))
	for i, value := range values {
		literals[i] = datapumpSQLLiteral(value)
	}
	return "IN (" + strings.Join(literals, ",") + ")"
}

// datapumpOpenScript carries the anonymous PL/SQL block from OPEN to START_JOB together with its
// argument builder. They are bundled because every :placeholder in the SQL needs a bind value,
// and returning them in one struct means they cannot get out of step.
// bindArgs is a function: the base arguments are fixed by the closure at build time,
// and the handle OUT bind is appended at execution time.
type datapumpOpenScript struct {
	SQL string
	// bindArgs builds the named arguments; handle receives the job handle (OUT parameter).
	bindArgs func(handle *float64, oci bool) []any
}

// buildDatapumpOpenScript builds the start block, which runs on the pinned connection;
// :handle is the only OUT parameter (we pass the job name in, so it need not be read back).
func buildDatapumpOpenScript(request datapumpStartRequest, logFile string) datapumpOpenScript {
	var b strings.Builder
	// Named parameters
	args := []any{
		sql.Named("operation", request.Kind),
		sql.Named("job_mode", request.Mode),
		sql.Named("job_name", datapumpJobName(request)),
		sql.Named("directory", request.Directory),
		sql.Named("dumpfile", request.DumpFile),
		sql.Named("logfile", logFile),
	}

	// Note: -- comments inside the PL/SQL string literal must be English;
	// TestPLDebugUserFacingStringsAreEnglish forbids Chinese in user-visible diagnostics.
	b.WriteString(`DECLARE
  h NUMBER;
BEGIN
  -- deterministic job name supplied by the caller (see datapumpJobName).
  -- OPEN uses POSITIONAL arguments: MODE is a PL/SQL reserved word and cannot
  -- appear as a named parameter (ORA-06550 / PLS-00103), so the signature is
  -- OPEN(operation, mode, remote_link, job_name, version).
  h := SYS.DBMS_DATAPUMP.OPEN(:operation, :job_mode, NULL, :job_name, 'COMPATIBLE');
  -- dump file inside the DIRECTORY object
  SYS.DBMS_DATAPUMP.ADD_FILE(handle => h, filename => :dumpfile, directory => :directory, filetype => SYS.DBMS_DATAPUMP.KU$_FILE_TYPE_DUMP_FILE);
  -- log file inside the same DIRECTORY object
  SYS.DBMS_DATAPUMP.ADD_FILE(handle => h, filename => :logfile, directory => :directory, filetype => SYS.DBMS_DATAPUMP.KU$_FILE_TYPE_LOG_FILE);
`)
	// Build filters per mode: schema mode selects schemas, table mode selects table names.
	if request.Mode == datapumpModeSchema {
		expr := datapumpNameListExpr(request.Schemas)
		b.WriteString("  SYS.DBMS_DATAPUMP.METADATA_FILTER(handle => h, name => 'SCHEMA_EXPR', value => " + datapumpSQLLiteral(expr) + ");\n")
	} else {
		// Standard Oracle practice: table mode uses two filters (NAME_EXPR holds only table names,
		// SCHEMA_EXPR the schemas); some versions reject NAME_EXPR='IN(CMS.EMP)'.
		tableSchemas, tableNames := datapumpSplitTableNames(request.Tables)
		nameExpr := datapumpNameListExpr(tableNames)
		b.WriteString("  SYS.DBMS_DATAPUMP.METADATA_FILTER(handle => h, name => 'NAME_EXPR', value => " + datapumpSQLLiteral(nameExpr) + ");\n")
		if len(tableSchemas) > 0 {
			schemaExpr := datapumpNameListExpr(tableSchemas)
			b.WriteString("  SYS.DBMS_DATAPUMP.METADATA_FILTER(handle => h, name => 'SCHEMA_EXPR', value => " + datapumpSQLLiteral(schemaExpr) + ");\n")
		}
	}
	// Import only: schema remap (e.g. SCOTT → SCOTT2).
	if request.RemapSchemaFrom != "" {
		args = append(args, sql.Named("remap_from", request.RemapSchemaFrom), sql.Named("remap_to", request.RemapSchemaTo))
		b.WriteString("  SYS.DBMS_DATAPUMP.METADATA_REMAP(handle => h, name => 'REMAP_SCHEMA', old_value => :remap_from, value => :remap_to);\n")
	}
	// Import only: action when the table already exists (upper-cased before binding).
	if request.TableExistsAction != "" {
		args = append(args, sql.Named("table_exists_action", strings.ToUpper(request.TableExistsAction)))
		b.WriteString("  SYS.DBMS_DATAPUMP.SET_PARAMETER(handle => h, name => 'TABLE_EXISTS_ACTION', value => :table_exists_action);\n")
	}
	// Export only: compression.
	if request.Compression {
		b.WriteString("  SYS.DBMS_DATAPUMP.SET_PARAMETER(handle => h, name => 'COMPRESSION', value => 'ALL');\n")
	}
	b.WriteString(`  -- start the job (runs in server background; this session polls progress)
  SYS.DBMS_DATAPUMP.START_JOB(handle => h);
  -- hand the handle back to Go via the OUT bind
  :handle := h;
END;`)

	return datapumpOpenScript{
		SQL: b.String(),
		// The closure captures args above and appends the handle OUT bind at execution time.
		bindArgs: func(handle *float64, oci bool) []any {
			return append(args, sql.Named("handle", datapumpNumberOut(handle, oci)))
		},
	}
}

// Status snapshot returned to the host by the oracle_datapump_status RPC.
// Numeric fields are float64 because they come from Oracle NUMBER OUT binds.
type datapumpStatusValues struct {
	JobState  string  `json:"jobState"`
	Percent   float64 `json:"percent"`
	PhaseCode float64 `json:"phaseCode"`
	// ErrorText joins at most datapumpStatusErrorLimit error log lines (newline-separated);
	// ErrorCount is the server's full error count (may exceed the truncated number).
	ErrorText  string  `json:"errorText"`
	ErrorCount float64 `json:"errorCount"`
}

const (
	datapumpStatusErrorLimit = 20
	// 32767 is the PL/SQL VARCHAR2 limit; OUT bind sizes must not exceed it on either driver.
	datapumpErrorTextMaxLen = 32767
)

// buildDatapumpStatusScript builds the status poll block, the core trick of the design.
//
// GET_STATUS's OUT parameter st is the complex object type KU$_STATUS1020, and go-ora cannot bind
// Oracle object types, so the object lives only inside the PL/SQL block, which splits it into scalars
// (percent, phase, error text) and puts them in bind variables. Only scalars cross the driver boundary.
//
// GET_STATUS's timeout means "wait for a status change or the timeout": during a long export with no
// change it returns an empty status object (percent becomes NULL). So the engine binds
// timeout to 0 (return the current status immediately) and the Go-side sleep sets the poll rate.
//
// Field names verified on a real 19c server on 2026-11-14 (type definitions in dba_source):
//   ku$_Status1020.job_status → ku$_JobStatus1020{percent_done, phase, state, ...}
//   ku$_Status1020.error      → ku$_LogEntry1010 = TABLE OF ku$_LogLine1010{LogText, ...}
// Note it is percent_done (not percent); do not "fix" it.
func buildDatapumpStatusScript(timeoutSecs int) (string, func(values *datapumpStatusValues, handle float64, oci bool) []any) {
	// Fill the count limit and length limit into the %d placeholders.
	// (-- comments inside the block stay English: see the top of the file)
	script := fmt.Sprintf(`DECLARE
  h         NUMBER        := :handle;      -- handle supplied by the Go side
  st        SYS.KU$_STATUS1020;           -- complex object, block-local only
  js        VARCHAR2(35);
  err_text  VARCHAR2(32767);
  err_count PLS_INTEGER;
BEGIN
  SYS.DBMS_DATAPUMP.GET_STATUS(handle => h, mask => SYS.DBMS_DATAPUMP.KU$_STATUS_JOB_DESC + SYS.DBMS_DATAPUMP.KU$_STATUS_JOB_STATUS, timeout => :timeout_secs, job_state => js, status => st);
  :job_state := js;                       -- destructure the object into scalars
  -- NVL guards: with a nonzero GET_STATUS timeout and no state change, the
  -- returned status object can be empty (job_status NULL) and the binds would
  -- receive NULL. timeout is bound as 0 by the engine, but stay defensive.
  :percent   := NVL(st.job_status.percent_done, 0); -- progress 0-100
  :phase     := NVL(st.job_status.phase, 0);        -- phase code
  err_count := 0;
  IF st.error IS NOT NULL THEN
    err_count := st.error.COUNT;          -- full server-side error count
    FOR i IN 1 .. LEAST(st.error.COUNT, %d) LOOP   -- first N entries only
      -- SUBSTR caps the length; NULL || x = x in Oracle, so concat starts empty
      err_text := SUBSTR(err_text || st.error(i).logText || CHR(10), 1, %d);
    END LOOP;
  END IF;
  :error_count := err_count;
  :error_text  := err_text;
END;`, datapumpStatusErrorLimit, datapumpErrorTextMaxLen)

	// The second return value is a builder that takes the snapshot pointer and handle and
	// assembles the 7 bind arguments for the driver (inputs by value, outputs by address).
	bindArgs := func(values *datapumpStatusValues, handle float64, oci bool) []any {
		return []any{
			sql.Named("handle", handle),
			sql.Named("timeout_secs", timeoutSecs),
			sql.Named("job_state", datapumpStringOut(&values.JobState, 64, oci)),
			sql.Named("percent", datapumpNumberOut(&values.Percent, oci)),
			sql.Named("phase", datapumpNumberOut(&values.PhaseCode, oci)),
			sql.Named("error_count", datapumpNumberOut(&values.ErrorCount, oci)),
			sql.Named("error_text", datapumpStringOut(&values.ErrorText, datapumpErrorTextMaxLen, oci)),
		}
	}
	return script, bindArgs
}

// Cancel: STOP_JOB stops immediately (immediate=1) and keep_master=0 also drops the master table,
// leaving nothing behind on the server (unlike killing the process in approach A).
const datapumpStopScript = `BEGIN
  SYS.DBMS_DATAPUMP.STOP_JOB(handle => :handle, immediate => 1, keep_master => 0);
END;`

// Detach: unlink this session from the job (used when the job finishes normally).
const datapumpDetachScript = `BEGIN
  SYS.DBMS_DATAPUMP.DETACH(handle => :handle);
END;`

// Preflight queries (plan §3.2.1): plain SELECTs run on the pinned connection before OPEN,
// one round trip each, so problems that would fail minutes in are reported within a second of clicking Start.
const (
	// Server path of the DIRECTORY object (no row = the object does not exist).
	datapumpPreflightDirectorySQL = `SELECT DIRECTORY_PATH FROM SYS.ALL_DIRECTORIES WHERE DIRECTORY_NAME = UPPER(:directory)`

	// Number of READ/WRITE privileges the current user has on the directory (direct + PUBLIC + via roles; 2 means both).
	// The GRANTEE filter is required: USER_TAB_PRIVS also lists grants I made as grantor/owner,
	// which would otherwise count other users' privileges as mine.
	datapumpPreflightDirectoryPrivSQL = `SELECT
  (SELECT COUNT(DISTINCT PRIVILEGE) FROM SYS.USER_TAB_PRIVS WHERE TABLE_NAME = UPPER(:directory) AND PRIVILEGE IN ('READ','WRITE') AND GRANTEE IN (USER, 'PUBLIC')) +
  (SELECT COUNT(DISTINCT PRIVILEGE) FROM SYS.ROLE_TAB_PRIVS WHERE TABLE_NAME = UPPER(:directory) AND PRIVILEGE IN ('READ','WRITE') AND ROLE IN (SELECT GRANTED_ROLE FROM SYS.USER_ROLE_PRIVS))
FROM SYS.DUAL`

	// Whether the user holds the full export/import role (needed across schemas), checked per operation type.
	datapumpPreflightExportRoleSQL = `SELECT COUNT(*) FROM SYS.USER_ROLE_PRIVS WHERE GRANTED_ROLE = 'EXP_FULL_DATABASE'`
	datapumpPreflightImportRoleSQL = `SELECT COUNT(*) FROM SYS.USER_ROLE_PRIVS WHERE GRANTED_ROLE = 'IMP_FULL_DATABASE'`

	// Database version (e.g. "19.0.0.0.0"); v1 requires ≥ 11g.
	datapumpPreflightVersionSQL = `SELECT VERSION FROM SYS.PRODUCT_COMPONENT_VERSION WHERE PRODUCT LIKE 'Oracle Database%'`

	// Current user (for cross-schema privilege checks).
	datapumpPreflightUserSQL = `SELECT SYS_CONTEXT('USERENV','SESSION_USER') FROM SYS.DUAL`

	// Write probe: write a temporary file to the directory and delete it. On 19c, ADD_FILE only raises
	// a misleading ORA-39001 for paths the database process cannot write; UTL_FILE
	// finds the real cause up front (path missing / the oracle OS user cannot write).
	datapumpPreflightProbeWriteSQL = `DECLARE
  f UTL_FILE.FILE_TYPE;
BEGIN
  f := UTL_FILE.FOPEN(UPPER(:directory), 'dbx_dp_probe.tmp', 'W', 128);
  UTL_FILE.PUT_LINE(f, 'dbx data pump preflight probe');
  UTL_FILE.FCLOSE(f);
  UTL_FILE.FREMOVE(UPPER(:directory), 'dbx_dp_probe.tmp');
END;`
)

// datapumpSplitTableNames splits a SCHEMA.TABLE list into two de-duplicated lists.
// Prefixed names contribute their schema; unprefixed ones are left out of the schema list (filled in by the caller).
func datapumpSplitTableNames(tables []string) (schemas, names []string) {
	seen := map[string]bool{}
	for _, table := range tables {
		parts := strings.SplitN(table, ".", 2)
		if len(parts) == 2 {
			if !seen[parts[0]] {
				seen[parts[0]] = true
				schemas = append(schemas, parts[0])
			}
			names = append(names, parts[1])
		} else {
			names = append(names, table)
		}
	}
	return schemas, names
}
