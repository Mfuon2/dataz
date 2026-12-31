package main

import (
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"
)

// DSN construction for OCI (thick) connections.
//
// No godror import and no build tag: this is pure string assembly, so
// the thin build and CI's regular `go test` cover these rules. The part that actually loads the Oracle
// client is in oci.go (build tag oci).

// buildOCIDSN normalises DBX's connection details into a godror connection string.
//
// It uses godror's logfmt form (anything containing `connectString=` is parsed as parameters):
// only the URL and logfmt forms parse parameters, the old `user/pass@connectString` form does not,
// and we must pass timezone (godror requires an explicit connection time zone, otherwise it cannot tell
// how to convert TIMESTAMP WITH LOCAL TIME ZONE). Fetch batch size is a per-statement option;
// godror's DSN parser has no prefetchRows/fetchArraySize keys, so it cannot go in the connection string.
//
// Process-level settings still come from the launch environment DBX injects: the Instant Client directory is on PATH,
// and TNS_ADMIN points to the directory holding tnsnames.ora. Both are fixed when the agent process starts
// and cannot change after connecting.
func buildOCIDSN(params connectParams) (string, error) {
	check := params
	check.DriverProfile = "oci"
	if _, _, err := oracleLegacyOptions(check); err != nil {
		return "", err
	}
	target, timeoutApplies := ociConnectTarget(params)
	if target == "" {
		return "", errors.New("OCI connection requires a host with a service name, or a TNS alias")
	}
	if timeoutApplies {
		// godror's Ping/Open honour only the timeout in the connection string, not the context deadline,
		// so descriptors (without their own Oracle Net timeout) must carry the user's configured budget.
		if secs := int(params.effectiveConnectTimeout(0) / time.Second); secs > 0 {
			target = withOCIDescriptorConnectTimeout(target, secs)
		}
	}
	fields := []string{
		"connectString=" + ociLogfmtValue(target),
		"user=" + ociLogfmtValue(params.Username),
		"password=" + ociLogfmtValue(params.Password),
	}
	// The session time zone is set by the client (OCI/NLS); tell godror explicitly to convert with the local zone,
	// which silences the "SESSIONTIMEZONE differs from SYSTIMESTAMP" warning.
	fields = append(fields, "timezone="+ociLogfmtValue("Local"))
	if params.SysDBA {
		fields = append(fields, "sysdba=1")
	}
	return strings.Join(fields, " "), nil
}

// ociConnectTarget returns the OCI connect target: a full connect descriptor or a TNS alias.
//
// The second return value says whether CONNECT_TIMEOUT can be appended. A TNS alias cannot
// (aliases cannot carry Easy Connect parameters; their timeout comes from tnsnames.ora/Oracle Net).
// The other forms, descriptors DBX builds and a single user-supplied (DESCRIPTION=...) descriptor,
// get the user's configured budget when they do not declare CONNECT_TIMEOUT themselves;
// (DESCRIPTION_LIST=...), descriptors with Easy Connect parameters or a declared timeout stay as they are.
//
// Prefer the connection string DBX sends (oci8 or thin form, both parsed by the same rules);
// without one, fall back to host + port + service name so hand-built connections work too.
func ociConnectTarget(params connectParams) (string, bool) {
	info := parseOracleJDBCURL(params.ConnectionString)
	switch info.Kind {
	case "descriptor":
		return info.Descriptor, true
	case "tns":
		return info.Database, false
	case "service":
		return ociDescriptor(info.Host, info.Port, "SERVICE_NAME", info.Database), true
	case "sid":
		return ociDescriptor(info.Host, info.Port, "SID", info.Database), true
	}
	host := strings.TrimSpace(params.Host)
	database := strings.TrimSpace(params.Database)
	if host == "" || database == "" {
		return "", false
	}
	port := params.Port
	if port <= 0 {
		port = 1521
	}
	return ociDescriptor(host, port, "SERVICE_NAME", database), true
}

// withOCIDescriptorConnectTimeout appends CONNECT_TIMEOUT at the DESCRIPTION level,
// equivalent to Easy Connect's connect_timeout. It only handles a single DESCRIPTION descriptor;
// targets that already declare it or carry Easy Connect parameters stay as they are. Oracle Net allows
// whitespace around the parameter name and equals sign, so it is matched by syntax, not a fixed string.
func withOCIDescriptorConnectTimeout(descriptor string, secs int) string {
	trimmed := strings.TrimSpace(descriptor)
	if secs <= 0 || !strings.HasSuffix(trimmed, ")") || !oracleOCIDescriptionPrefixRegexp.MatchString(trimmed) {
		return descriptor
	}
	if oracleOCIConnectTimeoutRegexp.MatchString(trimmed) {
		return descriptor
	}
	return trimmed[:len(trimmed)-1] + fmt.Sprintf("(CONNECT_TIMEOUT=%d)", secs) + ")"
}

var (
	oracleOCIDescriptionPrefixRegexp = regexp.MustCompile(`(?i)^\(\s*DESCRIPTION\s*=`)
	oracleOCIConnectTimeoutRegexp    = regexp.MustCompile(`(?i)\(\s*CONNECT_TIMEOUT\s*=`)
)

func ociDescriptor(host string, port int, key, value string) string {
	return fmt.Sprintf(
		"(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=%s)(PORT=%d))(CONNECT_DATA=(%s=%s)))",
		host, port, key, value,
	)
}

// ociLogfmtValue quotes a value per logfmt rules and escapes backslashes, quotes and newlines/tabs.
// Only these predictable escapes are used (not strconv.Quote's \xNN/\uNNNN forms),
// because godror's decoder only understands the common backslash escapes.
func ociLogfmtValue(value string) string {
	replacer := strings.NewReplacer(
		`\`, `\\`,
		`"`, `\"`,
		"\n", `\n`,
		"\r", `\r`,
		"\t", `\t`,
	)
	return `"` + replacer.Replace(value) + `"`
}
