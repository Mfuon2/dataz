package main

import (
	"strings"
)

// Request body of the oracle_datapump_start RPC.
// Wire field names are camelCase to match the host-side serde contract.
type datapumpStartRequest struct {
	OperationID string `json:"operationId"`
	// Kind selects the DBMS_DATAPUMP operation: "export" or "import".
	Kind string `json:"kind"`
	// Mode selects the job mode: "schema" or "table"; v1 has no FULL.
	Mode string `json:"mode"`
	// Directory is the Oracle DIRECTORY object name; the database server writes the dump/log files
	// to the server path the object points to.
	Directory string `json:"directory"`
	DumpFile  string `json:"dumpfile"`
	// LogFile is optional; when empty, defaultDatapumpLogFile derives it from DumpFile.
	LogFile string `json:"logfile"`
	// Schemas goes with schema mode and Tables with table mode;
	// only one list may be set, and it must match Mode.
	Schemas []string `json:"schemas"`
	Tables  []string `json:"tables"`
	// RemapSchemaFrom/To: on import, map the dump's source schema to a target schema
	// (DBMS_DATAPUMP METADATA_REMAP REMAP_SCHEMA). Import only.
	RemapSchemaFrom string `json:"remapSchemaFrom"`
	RemapSchemaTo   string `json:"remapSchemaTo"`
	// TableExistsAction is SKIP/TRUNCATE/APPEND/REPLACE. Import only.
	TableExistsAction string `json:"tableExistsAction"`
	// Compression enables COMPRESSION=ALL on export.
	Compression bool `json:"compression"`
}

const (
	datapumpKindExport = "export"
	datapumpKindImport = "import"

	datapumpModeSchema = "schema"
	datapumpModeTable  = "table"
)

func datapumpTableExistsActionValid(action string) bool {
	switch action {
	case "SKIP", "TRUNCATE", "APPEND", "REPLACE":
		return true
	default:
		return false
	}
}

// validate follows prepareLegacyJob's reason-code style: it returns a machine-readable snake_case
// reason code plus the failing field name, so the host can report precisely instead of a vague "invalid request".
func (r datapumpStartRequest) validate() (reason, field string) {
	if r.OperationID == "" || len(r.OperationID) > 128 || strings.ContainsRune(r.OperationID, '\x00') {
		return "datapump_request_invalid", "operationId"
	}
	if r.Kind != datapumpKindExport && r.Kind != datapumpKindImport {
		return "datapump_kind_invalid", "kind"
	}
	if r.Mode != datapumpModeSchema && r.Mode != datapumpModeTable {
		return "datapump_mode_invalid", "mode"
	}
	if reason, field := datapumpValidateName(r.Directory, "directory", 128); reason != "" {
		return reason, field
	}
	if r.DumpFile == "" {
		return "datapump_dumpfile_required", "dumpfile"
	}
	if reason, field := datapumpValidateFilePart(r.DumpFile, "dumpfile"); reason != "" {
		return reason, field
	}
	if r.LogFile != "" {
		if reason, field := datapumpValidateFilePart(r.LogFile, "logfile"); reason != "" {
			return reason, field
		}
	}
	// Only one object list may be set, and it must match the mode.
	if len(r.Schemas) > 0 && len(r.Tables) > 0 {
		return "datapump_mode_conflict", "schemas"
	}
	if r.Mode == datapumpModeSchema {
		if len(r.Schemas) == 0 {
			return "datapump_schemas_required", "schemas"
		}
		for _, schema := range r.Schemas {
			if reason, field := datapumpValidateName(schema, "schemas", 128); reason != "" {
				return reason, field
			}
		}
	} else {
		if len(r.Tables) == 0 {
			return "datapump_tables_required", "tables"
		}
		for _, table := range r.Tables {
			if reason, field := datapumpValidateTableName(table); reason != "" {
				return reason, field
			}
		}
	}
	// Remap from/to must both be set or both be empty.
	if (r.RemapSchemaFrom == "") != (r.RemapSchemaTo == "") {
		return "datapump_remap_incomplete", "remapSchemaFrom"
	}
	if r.RemapSchemaFrom != "" && r.Kind != datapumpKindImport {
		return "datapump_remap_import_only", "remapSchemaFrom"
	}
	if r.RemapSchemaFrom != "" {
		if reason, field := datapumpValidateName(r.RemapSchemaFrom, "remapSchemaFrom", 128); reason != "" {
			return reason, field
		}
		if reason, field := datapumpValidateName(r.RemapSchemaTo, "remapSchemaTo", 128); reason != "" {
			return reason, field
		}
	}
	if r.TableExistsAction != "" {
		if r.Kind != datapumpKindImport {
			return "datapump_table_exists_action_import_only", "tableExistsAction"
		}
		if !datapumpTableExistsActionValid(strings.ToUpper(r.TableExistsAction)) {
			return "datapump_table_exists_action_invalid", "tableExistsAction"
		}
	}
	if r.Compression && r.Kind != datapumpKindExport {
		return "datapump_compression_export_only", "compression"
	}
	return "", ""
}

// datapumpValidateName validates identifiers that are concatenated into PL/SQL expression strings
// (METADATA_FILTER values): quotes, NUL bytes and path separators are never allowed.
// Length is capped at Oracle's identifier limit.
func datapumpValidateName(value, field string, maxLen int) (reason, fieldName string) {
	if value == "" {
		return "datapump_name_required", field
	}
	if len(value) > maxLen || strings.ContainsRune(value, '\x00') || strings.ContainsAny(value, "'\"/\\") {
		return "datapump_name_invalid", field
	}
	return "", ""
}

// datapumpValidateFilePart restricts dump/log file names to a single file name:
// no directory separators (the DIRECTORY object supplies the path).
func datapumpValidateFilePart(value, field string) (reason, fieldName string) {
	if len(value) > 255 || strings.ContainsRune(value, '\x00') || strings.ContainsAny(value, "/\\") {
		return "datapump_filename_invalid", field
	}
	return "", ""
}

// datapumpValidateTableName accepts TABLE or SCHEMA.TABLE (at most one dot);
// each part is validated with datapumpValidateName's identifier rules.
func datapumpValidateTableName(value string) (reason, fieldName string) {
	parts := strings.Split(value, ".")
	if len(parts) > 2 {
		return "datapump_table_name_invalid", "tables"
	}
	for _, part := range parts {
		if reason, field := datapumpValidateName(part, "tables", 128); reason != "" {
			return reason, field
		}
	}
	return "", ""
}

// defaultDatapumpLogFile derives the log file name from the dump file name when the request has none.
func defaultDatapumpLogFile(dumpFile string) string {
	if strings.HasSuffix(strings.ToLower(dumpFile), ".dmp") {
		return dumpFile[:len(dumpFile)-len(".dmp")] + ".log"
	}
	return dumpFile + ".log"
}

// datapumpJobName produces a deterministic DBMS_DATAPUMP job name per operation:
// DBX_EXPORT_<operationId> / DBX_IMPORT_<operationId>, sanitised and
// truncated to Oracle's 30-byte job name limit. Deterministic names mean:
//  1. retries with the same operationId are idempotent and never start a second job;
//  2. leftover master tables on the server are easy to recognise as DBX's.
func datapumpJobName(request datapumpStartRequest) string {
	var builder strings.Builder
	builder.WriteString("DBX_")
	builder.WriteString(strings.ToUpper(request.Kind))
	builder.WriteString("_")
	// Replace non-alphanumeric characters with X (Oracle object names do not allow characters such as -).
	for _, r := range request.OperationID {
		switch {
		case r >= '0' && r <= '9', r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z':
			builder.WriteRune(r)
		default:
			builder.WriteByte('X')
		}
	}
	name := strings.ToUpper(builder.String())
	if len(name) > 30 {
		name = name[:30]
	}
	return name
}
