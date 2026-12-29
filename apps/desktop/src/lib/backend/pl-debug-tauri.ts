import { invoke } from "@tauri-apps/api/core";
import type { PlDebugTargetSignature } from "@/lib/debug/plDebugProtocol";
import type { CompositeRoot } from "@/lib/debug/plDebugComposite";

/**
 * PL/SQL debugging (Oracle).
 *
 * The backend is the Java agent's two connections (debuggee + debugger) plus DBMS_DEBUG;
 * each function here maps to one Tauri command. resume/step/abort block: they don't return
 * until the program suspends at the next stop, and the UI should keep the button busy meanwhile.
 */

/**
 * Capability report of one connection.
 *
 * `supported` answers only "can this server be debugged at all". A server can be
 * fully debuggable and still lack DBMS_DEBUG.GET_VALUES (stock Oracle 21c XE
 * declares GET_VALUE only): breakpoints, stepping and the backtrace work, but
 * `get_variables` cannot return anything. That partial state is reported by
 * `variablesSupported`, which is a separate axis from `supported` — conflating
 * the two would disable the whole debugger for a server that only lacks
 * variable inspection.
 */
export interface PlDebugProbeResult {
  supported: boolean;
  capabilities?: Record<string, { status?: string; canAttempt?: boolean; evidence?: string }>;
  dbmsDebug?: boolean;
  dbmsOutput?: boolean;
  /**
   * Whether the variables panel can show values at all. Two server shapes count:
   * `GET_VALUES` (OceanBase Oracle mode: one call lists the whole frame) and stock
   * Oracle's `GET_VALUE`, where the agent enumerates the names it can see (parameters +
   * source declarations) and reads each one -- see `variablesFallback`.
   */
  variablesSupported?: boolean;
  /**
   * "get_value" when the variables come from the one-name-per-call fallback: the panel
   * then notes that only scalars the source declares are visible (compound types and
   * collections are not).
   */
  variablesFallback?: string;
  /** Required DBMS_DEBUG subroutines the server does not expose. */
  missingProcedures?: string[];
  /** Optional subroutines the server does not expose (degrades one feature each). */
  missingOptionalProcedures?: string[];
  /** Backend-authored explanation; display it verbatim, never re-authored here. */
  reason?: string;
}

export interface PlDebugParam {
  name: string;
  /** IN | OUT | IN OUT */
  mode: string;
  type: string;
  value?: string | null;
  typedValue?:
    | { kind: "number" | "text" | "date" | "timestamp" | "clob" | "nclob" | "binary_float" | "binary_double"; value: string }
    | { kind: "boolean"; value: boolean }
    | { kind: "timestamp_tz"; value: { local: string; offset: string; region: string | null } }
    | { kind: "timestamp_ltz"; value: { instant: string } }
    | { kind: "blob" | "raw"; value: { encoding: "base64"; data: string } }
    | CompositeRoot;
  inputState?: "value" | "null" | "default";
}

export interface PlDebugStartRequest {
  schema?: string | null;
  /** PROCEDURE | FUNCTION | ANONYMOUS */
  objectType: string;
  objectName?: string | null;
  packageName?: string | null;
  /** Anonymous block source (required when objectType = ANONYMOUS) */
  source?: string | null;
  params?: PlDebugParam[];
  targetSignature?: PlDebugTargetSignature;
  metadataPreparation?: "type_only";
}

export interface PlDebugBreakpoint {
  ignoreCount?: number;
  condition?: string;
  message?: string;
  hits?: number;
  owned?: boolean;
  registrationId?: string;
  sourceRefId?: string;
  sourceRevision?: number;
  nativeLine?: number | null;
  localActive?: boolean;
  owner?: string | null;
  name?: string | null;
  line?: number | null;
  breakpointNumber?: number | null;
  /** PROCEDURE | FUNCTION | ANONYMOUS */
  kind?: string | null;
}

export interface PlDebugSourceRef {
  id: string;
  sourceRevision: number;
  stopRevision: number;
  nativeFrameId: number;
  lineBasis: string;
  identityState: string;
  evidenceKind: string;
  objectType: string;
  source: string;
  lineOffset?: number;
  owner?: string | null;
  name?: string | null;
  objectId?: string | null;
  namespace?: number | null;
}

/** The Agent orders frames innermost first; native frame IDs remain engine-owned. */
export interface PlDebugFrame {
  frameIndex?: number;
  nativeFrameId?: number;
  sourceState?: string;
  sourceRef?: PlDebugSourceRef | null;
  /** Depth counted from the outermost frame (1 = outermost/entry), when known. */
  stackDepth?: number | null;
  /** 1-based source line of the frame, or null/0 when the server reported none. */
  line?: number | null;
  /**
   * Program identifier of the frame: the routine name, or the package name when
   * the frame runs inside a package member (see `programOwner`). The agent never
   * puts source text here — that goes to `source`.
   */
  program?: string | null;
  /** Owner of `program` for a package member; absent when the server did not report it. */
  programOwner?: string | null;
  /**
   * Source text of the frame's line. Oracle prints the source line where a frame
   * name would go, so the agent keeps it in its own field; it may be absent when
   * the server printed fewer lines than the listing has frames.
   */
  source?: string | null;
}

/**
 * One OUT / IN OUT parameter of the debugged routine, captured when the target
 * runs to completion (see `PlDebugStatus.outParams`).
 */
export interface PlDebugResultReference {
  generation: string;
  resultId: string;
  encoding: "utf16" | "base64";
  length: number;
  lengthUnit: "utf16" | "bytes";
  complete: boolean;
  truncated: boolean;
  state: "available" | "partial";
  error?: string;
  errorPath?: string;
}

export interface PlDebugCursorPreview {
  columns: string[];
  rows: (string | null)[][];
  complete: boolean;
}

export interface PlDebugOutParam {
  name: string;
  /** `OUT` | `IN OUT` */
  mode: string;
  type: string;
  value: string | null;
  resultRef?: PlDebugResultReference;
  cursorPreview?: PlDebugCursorPreview;
  error?: string;
  state?: string;
}

/** Function return value, captured when the debugged function runs to completion. */
export interface PlDebugReturnValue {
  type?: string | null;
  value?: string | null;
  resultRef?: PlDebugResultReference;
  state?: string;
}

export interface PlDebugStatus {
  exceptionBreakpoint?: boolean;
  capabilities?: Record<string, { status?: string; canAttempt?: boolean; message?: string; evidence?: string }>;
  breakpointRulesOwner?: "agent";
  breakpointRuleEvents?: Array<{ sequence: number; stopRevision: number; breakpointNumber: number; message?: string; warning?: string }>;
  sourceRef?: PlDebugSourceRef | null;
  sourceMappingState?: string;
  debugId?: string;
  owner?: string;
  terminated?: boolean;
  line?: string | null;
  program?: string | null;
  programOwner?: string | null;
  breakpoint?: number | null;
  reason?: number | null;
  stackDepth?: number | null;
  error?: string | null;
  expired?: boolean;
  message?: string;
  /** Raw DBMS_DEBUG.GET_VALUES JSON text (OceanBase) or `*name*type*value` text (Oracle) */
  scalarValues?: string;
  /** Variable list parsed by the backend (both formats flattened) */
  variables?: Array<{ name: string; value: string; type?: string }>;
  backtrace?: string;
  dbmsStatus?: number;
  output?: string;
  /**
   * Structured call stack, innermost frame first (see `PlDebugFrame`). Always an
   * array in `pl_debug_get_stack` responses, so the stack panel needs no nil check.
   */
  frames?: PlDebugFrame[];
  frameMappingState?: string;
  /**
   * The debuggee is parked because it raised (or is handling) an exception rather
   * than because it hit a breakpoint (`reason` is DBMS_DEBUG's exception/handler).
   */
  stoppedOnException?: boolean;
  /**
   * What DBMS_DEBUG does to the target on timeout (`SET_TIMEOUT_BEHAVIOUR`): 2 = `nodebug_on_timeout`
   * (calls `debug_off` on timeout so the program leaves debugging and keeps running), 0 = unknown/unset (server default
   * `continue_on_timeout`). Diagnostic field, not shown in the UI.
   */
  timeoutBehaviour?: number | null;
  /**
   * The exception-breakpoint resume loop hit its continuation cap without seeing
   * an exception, so it stopped rather than polling forever; `message` carries the
   * agent's explanation. Not an error: the session is still usable.
   */
  exceptionResumeTruncated?: boolean;
  /**
   * The agent's explanation when step_in didn't actually enter a subprogram (may include the normal case
   * "no call to step into on this line"); written by the backend, logged as is by the frontend.
   */
  stepHint?: string;
  /**
   * `resumeIgnoreBreakpoints` didn't run to completion (a breakpoint couldn't be disabled or the resume limit was hit);
   * `message` gives the reason; the program is then "stopped", not "finished".
   */
  runToEndIncomplete?: boolean;
  /**
   * OUT / IN OUT parameter values of the completed target. Only present once the
   * target ran to completion (never while it is parked), so an empty/absent array
   * means "not finished yet" rather than "no OUT parameters".
   */
  outParams?: PlDebugOutParam[];
  /** Return value of the completed target; only present for a function that finished. */
  returnValue?: PlDebugReturnValue | null;
}

export async function plDebugProbe(connectionId: string): Promise<PlDebugProbeResult> {
  return invoke("pl_debug_probe", { connectionId });
}

export async function plDebugStart(connectionId: string, database: string, request: PlDebugStartRequest): Promise<PlDebugStatus> {
  return invoke("pl_debug_start", { connectionId, database, request });
}

/**
 * The breakpoint add/remove response differs between agents: Java (oceanbase-oracle, currently on the
 * `feature/ob-oracle-pl-debug` branch) returns `{ok, breakpoints}`, Go (oracle) returns the array
 * directly. Callers only need the breakpoint list, so flatten it to an array here, so the store's local
 * cache behaves the same with either backend.
 */
function normalizeBreakpointResponse(response: unknown): PlDebugBreakpoint[] {
  if (Array.isArray(response)) return response as PlDebugBreakpoint[];
  const wrapped = (response as { breakpoints?: unknown } | null)?.breakpoints;
  return Array.isArray(wrapped) ? (wrapped as PlDebugBreakpoint[]) : [];
}

export async function plDebugSetBreakpoints(debugId: string, breakpoints: PlDebugBreakpoint[]): Promise<PlDebugBreakpoint[]> {
  return normalizeBreakpointResponse(await invoke("pl_debug_set_breakpoints", { debugId, breakpoints }));
}

export async function plDebugDeleteBreakpoints(debugId: string, breakpoints: PlDebugBreakpoint[]): Promise<PlDebugBreakpoint[]> {
  return normalizeBreakpointResponse(await invoke("pl_debug_delete_breakpoints", { debugId, breakpoints }));
}

export async function plDebugListBreakpoints(debugId: string): Promise<PlDebugBreakpoint[]> {
  return invoke("pl_debug_list_breakpoints", { debugId });
}

/**
 * Response of `pl_debug_set_breakpoint_enabled`: toggles an existing breakpoint in place on the server
 * (DBMS_DEBUG ENABLE_BREAKPOINT / DISABLE_BREAKPOINT) instead of deleting and re-adding it.
 *
 * `serverSupported = false` is a capability sentinel, not an error: the server lacks the primitive and callers should fall back to
 * the client-side path (delete + re-add). `result = 0` means success; otherwise `message` comes from the backend
 * with the reason (e.g. error_no_such_breakpt), shown as is by the frontend.
 */
export interface PlDebugBreakpointEnabledResult {
  ok: boolean;
  result: number;
  /** Whether the server supports the enable/disable primitive; when false the frontend must use the fallback path. */
  serverSupported: boolean;
  /** Backend explanation (no such breakpoint / primitive unsupported), shown as is. */
  message?: string;
  breakpointNumber?: number | null;
  enabled?: boolean;
}

/** Toggle an existing server breakpoint in place; falls back to delete + re-add when `serverSupported = false`. */
export async function plDebugSetBreakpointEnabled(debugId: string, breakpointNumber: number, enabled: boolean): Promise<PlDebugBreakpointEnabledResult> {
  return invoke("pl_debug_set_breakpoint_enabled", { debugId, breakpointNumber, enabled });
}

/**
 * Agent response envelope for SET_VALUE. Unlike the flat `PlDebugStatus` of step/resume, this wrapper
 * isn't flattened on the Rust side: the real (19c) response is `{ok, result, message, assignmentSemicolon,
 * snapshot}`; the stop position (`reason` etc.) is only inside `snapshot`, not at the top level.
 */
export interface PlDebugSetValueResult {
  ok?: boolean;
  /** DBMS_DEBUG.SET_VALUE return code (0 = success). */
  result?: number;
  /** Message ready to log (e.g. "succeeded after retrying with a trailing semicolon"). */
  message?: string;
  /** The assignment only succeeded after adding a trailing semicolon: DBMS_DEBUG needs a complete assignment statement. */
  assignmentSemicolon?: boolean;
  /** Session snapshot after the assignment; stop-position fields like `reason` (e.g. 6 = reason_enter) live here. */
  snapshot?: PlDebugStatus;
}

/**
 * Result of running a statement in the **debuggee session** (`DBMS_DEBUG.EXECUTE`).
 *
 * This is the only way to see the debug session's uncommitted state (uncommitted rows, package state): the debugger connection is a
 * separate session and read consistency hides those changes. `rows` are row texts returned by the server; `error` is the server's
 * own rejection reason (e.g. not stopped, ORA-00942).
 */
export interface PlDebugExecuteResult {
  ok?: boolean;
  rows?: Array<string | null>;
  count?: number;
  message?: string;
  error?: string;
  complete?: boolean;
  truncated?: boolean;
  resultError?: string;
}

/**
 * Runs a statement in the debuggee session's global context (frame# = -1), not the selected frame's local scope;
 * PL/SQL blocks (DECLARE/BEGIN) return the contents of the `:1` collection as result rows; plain SQL returns no rows.
 */
export async function plDebugExecute(debugId: string, sql: string, maxRows = 0): Promise<PlDebugExecuteResult> {
  return invoke("pl_debug_execute", { debugId, sql, maxRows });
}

/**
 * DBMS_DEBUG.SET_VALUE: change a variable/parameter value. frame/index locate the stack frame and the index of
 * the expanded item with that name (composite type field); the backend treats both as 0 when omitted.
 */
export async function plDebugSetValue(debugId: string, name: string, frame: number, index: number, value: string): Promise<PlDebugSetValueResult> {
  return invoke("pl_debug_set_value", { debugId, name, frame, index, value });
}

/** Exception breakpoint toggle: when on, the debugger suspends wherever an exception is raised. */
export async function plDebugSetExceptionBreakpoint(debugId: string, enabled: boolean): Promise<PlDebugStatus> {
  return invoke("pl_debug_set_exception_breakpoint", { debugId, enabled });
}

export async function plDebugResume(debugId: string): Promise<PlDebugStatus> {
  return invoke("pl_debug_resume", { debugId });
}

/** Run to the end ignoring breakpoints (ODC's resumeIgnoreBreakpoints). Blocks until the interpreter exits. */
export async function plDebugResumeIgnoreBreakpoints(debugId: string): Promise<PlDebugStatus> {
  return invoke("pl_debug_resume_ignore_breakpoints", { debugId });
}

export async function plDebugStepOver(debugId: string): Promise<PlDebugStatus> {
  return invoke("pl_debug_step_over", { debugId });
}

export async function plDebugStepIn(debugId: string): Promise<PlDebugStatus> {
  return invoke("pl_debug_step_in", { debugId });
}

export async function plDebugStepOut(debugId: string): Promise<PlDebugStatus> {
  return invoke("pl_debug_step_out", { debugId });
}

export async function plDebugAbort(debugId: string): Promise<PlDebugStatus> {
  return invoke("pl_debug_abort", { debugId });
}

export async function plDebugGetVariables(debugId: string, frame = 0): Promise<PlDebugStatus> {
  return invoke("pl_debug_get_variables", { debugId, frame });
}

export async function plDebugGetStack(debugId: string): Promise<PlDebugStatus> {
  return invoke("pl_debug_get_stack", { debugId });
}

export async function plDebugGetLog(debugId: string): Promise<PlDebugStatus> {
  return invoke("pl_debug_get_log", { debugId });
}

export async function plDebugClose(debugId: string): Promise<void> {
  return invoke("pl_debug_close", { debugId });
}
