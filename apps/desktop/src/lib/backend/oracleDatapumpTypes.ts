// Oracle Data Pump (DBMS_DATAPUMP via the oracle-go agent) — request/progress types shared
// by frontend and backend. Field names match Rust's `OracleDatapumpTaskRequest` /
// `OracleDatapumpProgress` (serde camelCase), which in turn match the Go agent's
// datapumpStartRequest / status snapshot.

export type OracleDatapumpKind = "export" | "import";
export type OracleDatapumpMode = "schema" | "table";

export interface OracleDatapumpRequest {
  taskId: string;
  connectionId: string;
  /** Oracle schema context for the agent session. */
  database: string;
  kind: OracleDatapumpKind;
  mode: OracleDatapumpMode;
  /** Oracle DIRECTORY object; the server writes the .dmp into it. */
  directory: string;
  dumpfile: string;
  logfile?: string | null;
  schemas: string[];
  tables: string[];
  /** Import only: REMAP_SCHEMA source → target. */
  remapSchemaFrom?: string | null;
  remapSchemaTo?: string | null;
  /** Import only: SKIP | REPLACE | TRUNCATE | APPEND. */
  tableExistsAction?: string | null;
  /** Export only: request COMPRESSION=ALL. */
  compression: boolean;
}

export type OracleDatapumpStatus = "Running" | "Done" | "Error" | "Cancelled";

export interface OracleDatapumpProgress {
  taskId: string;
  status: OracleDatapumpStatus;
  /** Current value of the agent-side state machine (running/succeeded/failed/...). */
  state: string;
  jobState?: string | null;
  percent?: number | null;
  /** KU$_JOB_STATUS1020 phase code (1 define / 2 execute / 3 finish). */
  phaseCode?: number | null;
  errorCount?: number | null;
  errorText?: string | null;
  elapsedMs?: number | null;
  /** Tagged terminal error for localization; absent while running. */
  error?: string | null;
}

export interface OracleDatapumpDirectory {
  name: string;
  /** Server path behind the DIRECTORY object (for display hints). */
  path: string;
}
