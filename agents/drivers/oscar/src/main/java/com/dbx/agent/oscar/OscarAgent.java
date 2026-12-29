package com.dbx.agent.oscar;

import com.dbx.agent.ConfiguredJdbcAgent;
import com.dbx.agent.DatabaseInfo;
import com.dbx.agent.JdbcAgentProfile;
import com.dbx.agent.JdbcIdentifiers;
import com.dbx.agent.MultiSessionJsonRpcServer;
import com.dbx.agent.ObjectSource;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * OSCAR v7 agent。
 *
 * <p>Shentong (Oscar) is an Oracle-compatible Chinese database whose system views (ALL_VIEWS/ALL_SOURCE/ALL_TRIGGERS/ALL_SEQUENCES, etc.)
 * largely match Oracle, with two key differences (tested on v7.0.8, see issue #5505):
 * <ul>
 *   <li>{@code DBMS_METADATA.GET_DDL} is unavailable ("Namespace DBMS_METADATA does not exist"),
 *       so view/procedure/function/trigger source is read from ALL_VIEWS.TEXT, ALL_SOURCE.TEXT and ALL_TRIGGERS.TRIGGER_BODY.</li>
 *   <li>The parser accepts neither {@code SET SCHEMA "x"} nor {@code ALTER SESSION SET CURRENT_SCHEMA},
 *       so schema switching uses PG-style {@code SET SEARCH_PATH TO "x"} (verified to work without affecting OWNER filtering in ALL_* views).</li>
 * </ul>
 *
 * <p>Table creation and editing are handled by the DBX core's Oracle-dialect SQL generator (Shentong supports ALTER TABLE
 * ADD/MODIFY/DROP/RENAME COLUMN, DROP/ADD PRIMARY KEY, COMMENT ON and CREATE/DROP INDEX);
 * this agent only provides metadata (standard JDBC metadata inherited from ConfiguredJdbcAgent) and object source.
 */
public final class OscarAgent extends ConfiguredJdbcAgent {
    public static final JdbcAgentProfile OSCAR_PROFILE = new JdbcAgentProfile(
        "com.oscar.Driver",
        "jdbc:oscar://{host}:{port}/{database}",
        2003
    );

    public OscarAgent() {
        super(OSCAR_PROFILE);
    }

    public static void main(String[] args) {
        new MultiSessionJsonRpcServer(OscarAgent::new).run();
    }

    /**
     * Shentong switches the default schema with {@code SET SEARCH_PATH TO "schema"} (PG style)
     * and supports neither Oracle's {@code ALTER SESSION SET CURRENT_SCHEMA} nor Dameng's {@code SET SCHEMA "x"}.
     * After switching, ALL_* views still filter by OWNER correctly, so owner semantics are unchanged.
     */
    @Override
    public String setSchemaSQL(String schema) {
        if (schema == null || schema.trim().isEmpty()) {
            return "";
        }
        return "SET SEARCH_PATH TO " + JdbcIdentifiers.INSTANCE.doubleQuote(schema);
    }

    @Override
    public List<DatabaseInfo> listDatabases() {
        return deduplicateDatabases(super.listDatabases());
    }

    static List<DatabaseInfo> deduplicateDatabases(List<DatabaseInfo> databases) {
        Map<String, DatabaseInfo> unique = new LinkedHashMap<>();
        for (DatabaseInfo database : databases) {
            // OSCAR normalizes unquoted database names to uppercase; keep the first JDBC spelling.
            unique.putIfAbsent(database.getName().toUpperCase(Locale.ROOT), database);
        }
        return new ArrayList<>(unique.values());
    }

    /**
     * Reads DDL source for views, procedures, functions, triggers, sequences and similar objects.
     *
     * <p>Shentong does not support DBMS_METADATA.GET_DDL, so each object type reads its system view:
     * <ul>
     *   <li>VIEW → ALL_VIEWS.TEXT (the full SELECT statement)</li>
     *   <li>PROCEDURE/FUNCTION/PACKAGE/PACKAGE_BODY/TYPE/TYPE_BODY → ALL_SOURCE.TEXT joined in LINE order</li>
     *   <li>TRIGGER → ALL_TRIGGERS.TRIGGER_BODY</li>
     *   <li>SEQUENCE → CREATE SEQUENCE rebuilt from ALL_SEQUENCES metadata</li>
     *   <li>MATERIALIZED_VIEW → Shentong has no ALL_MVIEWS; returns empty, read-only source</li>
     * </ul>
     */
    @Override
    public ObjectSource getObjectSource(String schema, String name, String objectType) {
        String type = objectType == null ? "" : objectType.trim().toUpperCase(Locale.ROOT);
        return unchecked(() -> {
            String source = switch (type) {
                case "VIEW" -> readViewSource(schema, name);
                case "PROCEDURE", "FUNCTION", "PACKAGE", "PACKAGE_BODY", "TYPE", "TYPE_BODY" -> readSourceText(schema, name, type);
                case "TRIGGER" -> readTriggerSource(schema, name);
                case "SEQUENCE" -> readSequenceSource(schema, name);
                // Shentong v7 has no materialized view system view (no ALL_MVIEWS); return empty source marked read-only so the UI does not offer editing.
                case "MATERIALIZED_VIEW" -> "";
                default -> throw new IllegalArgumentException("Unsupported object type: " + objectType);
            };
            boolean editable = !"MATERIALIZED_VIEW".equals(type);
            return new ObjectSource(name, objectType, schema, source, editable);
        });
    }

    private String readViewSource(String schema, String name) throws Exception {
        // ALL_VIEWS.TEXT already holds the full view definition (Shentong returns a schema-qualified SELECT).
        String sql = "SELECT TEXT FROM ALL_VIEWS WHERE OWNER = ? AND VIEW_NAME = ?";
        return scalarText(sql, schema, name);
    }

    private String readSourceText(String schema, String name, String type) throws Exception {
        // ALL_SOURCE stores procedure/function/package/type source by LINE; join in LINE order.
        // Key difference from Oracle (tested on v7.0.8): functions are also stored as TYPE='PROCEDURE' (no FUNCTION),
        // package bodies are stored with the package as TYPE='PACKAGE', type bodies as TYPE='TYPE'. So map objectType to the actual TYPE value.
        String sourceType = switch (type) {
            case "PROCEDURE", "FUNCTION" -> "PROCEDURE";
            case "PACKAGE", "PACKAGE_BODY" -> "PACKAGE";
            case "TYPE", "TYPE_BODY" -> "TYPE";
            default -> type;
        };
        String sql = "SELECT TEXT FROM ALL_SOURCE WHERE OWNER = ? AND NAME = ? AND TYPE = ? ORDER BY LINE";
        StringBuilder sb = new StringBuilder();
        try (PreparedStatement stmt = requireConnected().prepareStatement(sql)) {
            stmt.setString(1, schema);
            stmt.setString(2, name);
            stmt.setString(3, sourceType);
            try (ResultSet rs = stmt.executeQuery()) {
                while (rs.next()) {
                    String line = rs.getString(1);
                    if (line != null) {
                        sb.append(line);
                    }
                }
            }
        }
        return sb.toString();
    }

    private String readTriggerSource(String schema, String name) throws Exception {
        String sql = "SELECT TRIGGER_BODY FROM ALL_TRIGGERS WHERE OWNER = ? AND TRIGGER_NAME = ?";
        return scalarText(sql, schema, name);
    }

    private String readSequenceSource(String schema, String name) throws Exception {
        // Shentong has no DBMS_METADATA, so sequence source is rebuilt as CREATE SEQUENCE from ALL_SEQUENCES metadata.
        String sql = "SELECT MIN_VALUE, MAX_VALUE, INCREMENT_BY, CYCLE_FLAG, ORDER_FLAG, CACHE_SIZE "
            + "FROM ALL_SEQUENCES WHERE SEQUENCE_OWNER = ? AND SEQUENCE_NAME = ?";
        try (PreparedStatement stmt = requireConnected().prepareStatement(sql)) {
            stmt.setString(1, schema);
            stmt.setString(2, name);
            try (ResultSet rs = stmt.executeQuery()) {
                if (!rs.next()) {
                    return "";
                }
                String ref = JdbcIdentifiers.INSTANCE.doubleQuote(schema) + "." + JdbcIdentifiers.INSTANCE.doubleQuote(name);
                StringBuilder sb = new StringBuilder("CREATE SEQUENCE ").append(ref);
                String minValue = rs.getString("MIN_VALUE");
                String maxValue = rs.getString("MAX_VALUE");
                String increment = rs.getString("INCREMENT_BY");
                if (increment != null && !"1".equals(increment.trim())) {
                    sb.append(" INCREMENT BY ").append(increment.trim());
                }
                if (minValue != null && !"1".equals(minValue.trim())) {
                    sb.append(" MINVALUE ").append(minValue.trim());
                }
                if (maxValue != null) {
                    sb.append(" MAXVALUE ").append(maxValue.trim());
                }
                String cache = rs.getString("CACHE_SIZE");
                if (cache != null && !"0".equals(cache.trim())) {
                    sb.append(" CACHE ").append(cache.trim());
                } else {
                    sb.append(" NOCACHE");
                }
                if ("Y".equalsIgnoreCase(rs.getString("CYCLE_FLAG"))) {
                    sb.append(" CYCLE");
                } else {
                    sb.append(" NOCYCLE");
                }
                if ("Y".equalsIgnoreCase(rs.getString("ORDER_FLAG"))) {
                    sb.append(" ORDER");
                } else {
                    sb.append(" NOORDER");
                }
                sb.append(";");
                return sb.toString();
            }
        }
    }

    /** Reads a single-row, single-column text value (view/trigger source); returns an empty string when there is no row. */
    private String scalarText(String sql, String schema, String name) throws Exception {
        try (PreparedStatement stmt = requireConnected().prepareStatement(sql)) {
            stmt.setString(1, schema);
            stmt.setString(2, name);
            try (ResultSet rs = stmt.executeQuery()) {
                if (!rs.next()) {
                    return "";
                }
                String value = rs.getString(1);
                return value == null ? "" : value;
            }
        }
    }
}
