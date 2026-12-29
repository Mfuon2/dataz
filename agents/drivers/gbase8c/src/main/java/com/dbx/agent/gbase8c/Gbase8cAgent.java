package com.dbx.agent.gbase8c;

import com.dbx.agent.ConfiguredJdbcAgent;
import com.dbx.agent.DatabaseInfo;
import com.dbx.agent.JdbcAgentProfile;
import com.dbx.agent.MultiSessionJsonRpcServer;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;

/**
 * GBase 8c Agent。
 *
 * <p>GBase 8c runs on an openGauss kernel (PostgreSQL 9.2 era), so metadata could be hand-written
 * {@code pg_catalog} queries, but on a real server {@code JOIN LATERAL} is unsupported and
 * {@code pg_catalog.to_regclass} does not exist; between them they break {@code PostgresLikeAgent}'s
 * three hot paths (primaryKeys / listIndexes / listForeignKeys) and view source, so this uses
 * the vendor JDBC driver's {@link java.sql.DatabaseMetaData} (the {@link ConfiguredJdbcAgent} route).
 *
 * <p>Users must supply the vendor driver: {@code jdbc:gbase8c://} + {@code com.gbase8c.Driver}
 * is its only entry point (it rejects {@code jdbc:postgresql://}), and the jar is in no public Maven repository.
 */
public final class Gbase8cAgent extends ConfiguredJdbcAgent {
    /**
     * GBase 8c's built-in system schemas.
     *
     * <p>On a real server {@code getSchemas()} returns 19 schemas, 17 of which are openGauss/GaussDB
     * internals; only {@code public} and user-created schemas should be visible. Names must be upper case
     * because {@code StandardJdbcMetadata} compares with {@code name.toUpperCase(Locale.ROOT)}.
     */
    static final Set<String> GBASE8C_EXCLUDED_SCHEMAS = Set.of(
        "AUDITADMIN",
        "AUDITUSER",
        "BLOCKCHAIN",
        "COVERAGE",
        "CSTORE",
        "DB4AI",
        "DBE_PERF",
        "DBE_PLDEBUGGER",
        "DBE_PLDEVELOPER",
        "DBE_SQL_UTIL",
        "INFORMATION_SCHEMA",
        "PG_CATALOG",
        "PKG_SERVICE",
        "SECURITYADMIN",
        "SNAPSHOT",
        "SQLADVISOR",
        "SYSADMIN"
    );

    /**
     * Ask the driver for TABLE / VIEW only.
     *
     * <p>{@link JdbcAgentProfile}'s default allow-list includes {@code SYSTEM TABLE} and {@code SYSTEM VIEW},
     * and the vendor driver does return them: 531 objects across schemas on a real server, 331 of them system objects
     * ({@code pg_catalog.gs_*}, {@code information_schema.sql_*}). The driver honours the types argument
     * (with only {@code TABLE}/{@code VIEW}, neither index rows nor system objects appear), so narrowing the list is enough;
     * {@code listTables} need not be overridden.
     */
    static final List<String> GBASE8C_TABLE_TYPES = List.of("TABLE", "VIEW");

    /**
     * The database list must be queried directly.
     *
     * <p>The inherited path is {@code StandardJdbcMetadata.listDatabases}'s
     * {@code conn.getMetaData().getCatalogs()}, which the vendor driver implements as only the connected database
     * (1 row on a real server that has 7 databases), so query {@code pg_database} instead.
     * {@code datistemplate = false} matches {@code PostgresLikeAgent}.
     */
    static final String LIST_DATABASES_SQL =
        "SELECT datname FROM pg_catalog.pg_database WHERE datistemplate = false ORDER BY datname";

    public static final JdbcAgentProfile GBASE8C_PROFILE = new JdbcAgentProfile(
        "com.gbase8c.Driver",
        "jdbc:gbase8c://{host}:{port}/{database}",
        5432,
        false,
        GBASE8C_EXCLUDED_SCHEMAS,
        GBASE8C_TABLE_TYPES,
        // The driver's getIdentifierQuoteString() returns a double quote in all four compatibility modes (A/B/C/PG),
        // and testing shows double-quoted identifiers work in all four while backticks are a syntax error in all four, so this fallback is correct:
        // do not wire it to gaussdbIdentifierQuote's M|B|MYSQL → backtick mapping.
        "\"",
        "SET search_path TO",
        // The last four positional arguments are: catalogFallbackEnabled=true (fall back to getSchemas(null)
        // when the driver's getSchemas(catalog) is unreliable), nativeTableDdlSupported=false, objectSourceSupported=false
        // (ConfiguredJdbcAgent.getObjectSource throws UnsupportedOperationException),
        // triggersSupported=false. The three match the capability matrix in plugins/connection-types/gbase8c.yaml.
        true,
        false,
        false,
        false
    );

    public Gbase8cAgent() {
        super(GBASE8C_PROFILE);
    }

    @Override
    protected boolean includeColumnCommentsInTableDdl() {
        return true;
    }

    @Override
    public List<DatabaseInfo> listDatabases() {
        return unchecked(() -> {
            List<DatabaseInfo> result = new ArrayList<>();
            try (PreparedStatement statement = requireConnection().prepareStatement(LIST_DATABASES_SQL);
                 ResultSet resultSet = statement.executeQuery()) {
                while (resultSet.next()) {
                    result.add(new DatabaseInfo(resultSet.getString("datname")));
                }
            }
            return result;
        });
    }

    public static void main(String[] args) {
        new MultiSessionJsonRpcServer(Gbase8cAgent::new).run();
    }
}
