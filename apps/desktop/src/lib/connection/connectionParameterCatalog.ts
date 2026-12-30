import { LITERAL_PARAMETER_SYNTAX, QUERY_PARAMETER_SYNTAX, SQLSERVER_PARAMETER_SYNTAX, TERADATA_PARAMETER_SYNTAX, type ParameterSyntax } from "./connectionParameterDocument";
import { MYSQL_DATA_CHARSETS } from "./mysqlDataCharset";

export interface ConnectionParameterContext {
  db_type: string;
  driver_profile?: string;
  connection_string?: string;
}

export interface ConnectionParameterDefinition {
  name: string;
  aliases?: string[];
  type: "string" | "boolean" | "integer" | "enum" | "file";
  choices?: string[];
  /** Informational only: a default is never persisted as an explicit override. */
  defaultValue?: string;
  min?: number;
  max?: number;
  repeatable?: boolean;
  secret?: boolean;
  required?: boolean;
  description: string;
  descriptionKey?: string;
  source: "dbx" | "driver";
  /** Existing controls edit the same url_params string, rather than separate copies. */
  managedBy?: "tls" | "charset";
}

export interface ConnectionParameterMetadata {
  available: boolean;
  parameters: ConnectionParameterDefinition[];
}

const param = (name: string, type: ConnectionParameterDefinition["type"], description: string, options: Partial<ConnectionParameterDefinition> = {}): ConnectionParameterDefinition => ({ name, type, description, source: "dbx", ...options });

// These are Dataz's actual native transport options, not Connector/J's property list.
// JDBC-reported definitions are merged separately and stay scoped to that driver.
const MYSQL_PARAMETERS = [
  param("charset", "string", "Connection character set. Dataz uses utf8mb4 when omitted.", { defaultValue: "utf8mb4" }),
  param("dataCharset", "enum", "Read-only decoding of historical bytes stored in latin1 text columns.", { choices: [...MYSQL_DATA_CHARSETS], managedBy: "charset", descriptionKey: "connection.mysqlDataCharsetHint" }),
  param("time_zone", "string", "Set the session time zone, for example +08:00 or UTC.", { aliases: ["time-zone", "timezone"] }),
  param("sessionVariables", "string", "Session variable assignments using Connector/J syntax.", { descriptionKey: "connection.sessionVariablesHint" }),
  param("localInfilePath", "file", "Explicitly allow a file for LOAD DATA LOCAL INFILE. Repeat for multiple files.", { repeatable: true, descriptionKey: "connection.localInfilePathHint" }),
  param("connect_timeout", "integer", "Connection timeout in seconds.", { min: 1, max: 300, aliases: ["connectTimeout"] }),
  param("ssl-mode", "enum", "TLS mode, shared with the TLS/SSL tab.", { aliases: ["sslmode"], choices: ["disabled", "preferred", "required", "verify_ca", "verify_identity"], managedBy: "tls" }),
  param("tlsServerName", "string", "For TCP forwarding, enter the database DNS name for SNI and certificate verification. This forces Verify Identity and keeps the configured host and port.", { managedBy: "tls" }),
  param("ssl-cert", "file", "Client certificate path on the machine running Dataz.", { aliases: ["sslcert"], managedBy: "tls" }),
  param("ssl-key", "file", "Client private key path on the machine running Dataz.", { aliases: ["sslkey"], managedBy: "tls", secret: true }),
  param("enable_cleartext_plugin", "boolean", "Allow the cleartext authentication plugin.", { aliases: ["allowCleartextPasswords"] }),
  param("setupMode", "enum", "Dataz connection initialization mode for MySQL-compatible gateways.", { aliases: ["setup_mode"], choices: ["standard", "compatible", "literal_floor"] }),
  param("proxysql", "boolean", "Use initialization compatible with ProxySQL."),
];

const POSTGRES_PARAMETERS = [
  param("application_name", "string", "Application name reported to the server."),
  param("connect_timeout", "integer", "Connection timeout in seconds.", { min: 1 }),
  param("options", "string", "Server startup options, such as -c search_path=app,public."),
  param("currentSchema", "string", "Default schema translated by Dataz into PostgreSQL startup options."),
  param("sslmode", "enum", "TLS mode, shared with the TLS/SSL tab.", { choices: ["disable", "prefer", "require", "verify-ca", "verify-full"], managedBy: "tls" }),
  param("sslrootcert", "file", "Root CA certificate path.", { managedBy: "tls" }),
  param("sslcert", "file", "Client certificate path.", { managedBy: "tls" }),
  param("sslkey", "file", "Client private key path.", { managedBy: "tls", secret: true }),
];

const ORACLE_PARAMETERS = [
  param("DBX_LEGACY_CHARSET", "enum", "Historical byte compatibility for US7ASCII databases using the Thin driver.", {
    choices: ["ZHS16GBK", "ZHS32GB18030", "AL32UTF8", "ZHT16MSWIN950"],
    descriptionKey: "connection.oracleLegacyCharsetHint",
  }),
];

export function connectionParameterSyntax(context: ConnectionParameterContext): ParameterSyntax {
  const url = context.connection_string?.trim().toLowerCase() ?? "";
  if (context.db_type === "sqlserver" || url.startsWith("jdbc:sqlserver:")) return SQLSERVER_PARAMETER_SYNTAX;
  if (context.db_type === "teradata" || url.startsWith("jdbc:teradata:")) return TERADATA_PARAMETER_SYNTAX;
  if (["db2", "informix", "gbase8s"].includes(context.db_type) || /^jdbc:(db2|informix-sqli|gbasedbt-sqli):/.test(url)) return { ...LITERAL_PARAMETER_SYNTAX, leadingColon: true };
  if (["exasol", "bigquery", "spanner"].includes(context.db_type) || url.startsWith("jdbc:exa:") || /^jdbc:(dremio|phoenix):/.test(url)) return LITERAL_PARAMETER_SYNTAX;
  // Oracle Go uses url.ParseQuery even in OCI mode; Oracle JDBC Easy Connect uses literal values.
  if (url.startsWith("jdbc:oracle:") || context.driver_profile === "oceanbase-oracle") return { separator: "&", encoding: "literal" };
  return QUERY_PARAMETER_SYNTAX;
}

export function connectionParameterCatalog(context: ConnectionParameterContext): ConnectionParameterDefinition[] {
  switch (context.db_type) {
    case "mysql": {
      const profile = context.driver_profile?.trim().toLowerCase() ?? "";
      // ConnectionConfig::needs_bare_mysql() routes these profiles through a fixed
      // Compatible setup mode. URL normalization also drops charset and may force
      // cleartext authentication; advertising those as overrides would be misleading.
      const bare = ["doris", "selectdb", "starrocks", "oceanbase", "manticoresearch"].includes(profile);
      return [
        ...MYSQL_PARAMETERS.filter((definition) => {
          if (definition.name === "dataCharset" && profile && profile !== "mysql") return false;
          if (bare && ["charset", "dataCharset", "setupMode", "proxysql", "enable_cleartext_plugin"].includes(definition.name)) return false;
          if (bare && definition.managedBy === "tls" && !["doris", "starrocks"].includes(profile)) return false;
          return true;
        }),
        ...(["doris", "selectdb", "starrocks"].includes(profile) ? [param("catalog", "string", "External catalog selected before the database.")] : []),
      ];
    }
    case "postgres":
    case "redshift":
      return [...POSTGRES_PARAMETERS];
    case "oracle":
      return context.driver_profile === "oci" ? [] : [...ORACLE_PARAMETERS];
    case "sqlserver":
      return context.driver_profile?.includes("legacy")
        ? []
        : [
            param("sqlserverEncryption", "enum", "Encryption setting for Dataz's native SQL Server transport. Omit to use automatic negotiation.", { choices: ["disabled"], aliases: ["encrypt"], managedBy: "tls" }),
            param(
              "authentication",
              "enum",
              "Sign-in method. ActiveDirectoryInteractive signs in to Microsoft Entra in the browser: with a user name you must sign in as that account; without one, the browser asks which account to use on every connection. ActiveDirectoryDefault uses the account currently signed in to the Azure CLI (az login) or Azure Developer CLI (azd auth login). The password is ignored for both.",
              { choices: ["SqlPassword", "ActiveDirectoryInteractive", "ActiveDirectoryDefault"], defaultValue: "SqlPassword" },
            ),
          ];
    case "redis":
      return [param("insecure", "boolean", "Disable verification of the TLS certificate.", { aliases: ["tls_insecure", "accept_invalid_certs"], managedBy: "tls" })];
    case "sqlite":
      return [param("sqlite_extension", "file", "An explicitly configured SQLite extension to load.", { repeatable: true })];
    default:
      return [];
  }
}

export function parameterDefinitionForKey(definitions: readonly ConnectionParameterDefinition[], key: string): ConnectionParameterDefinition | undefined {
  const normalized = key.trim().toLowerCase();
  return definitions.find((definition) => definition.name.toLowerCase() === normalized || definition.aliases?.some((alias) => alias.toLowerCase() === normalized));
}

/** Only newly edited values are validated; legacy overrides remain editable without silent changes. */
export function parameterValueError(definition: ConnectionParameterDefinition | undefined, value: string): "integer" | "boolean" | "choice" | null {
  if (!definition) return null;
  if (definition.type === "integer") {
    const number = Number(value);
    if (!/^-?\d+$/.test(value) || !Number.isSafeInteger(number) || (definition.min !== undefined && number < definition.min) || (definition.max !== undefined && number > definition.max)) return "integer";
  }
  if (definition.type === "boolean" && !["true", "false", "1", "0", "yes", "no", "on", "off"].includes(value.toLowerCase())) return "boolean";
  if (definition.choices && !definition.choices.some((choice) => choice.toLowerCase() === value.toLowerCase())) return "choice";
  return null;
}
