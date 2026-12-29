package com.dbx.agent.gbase8c;

import com.dbx.agent.ColumnInfo;
import com.dbx.agent.ConnectParams;
import com.dbx.agent.DatabaseInfo;
import com.dbx.agent.ExecuteQueryOptions;
import com.dbx.agent.ForeignKeyInfo;
import com.dbx.agent.IndexInfo;
import com.dbx.agent.ObjectInfo;
import com.dbx.agent.QueryResult;
import com.dbx.agent.TableInfo;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;

/**
 * End-to-end smoke test against a real GBase 8c instance, covering everything this agent adds to or overrides in its base class.
 *
 * <p>Requires the environment variables {@code DBX_TEST_GBASE8C_URL} (full {@code jdbc:gbase8c://…} URL),
 * {@code DBX_TEST_GBASE8C_USER} and {@code DBX_TEST_GBASE8C_PASSWORD}; optionally
 * {@code DBX_TEST_GBASE8C_SCHEMA} (default {@code public}) and
 * {@code DBX_TEST_GBASE8C_DATABASE} (default {@code postgres}).
 *
 * <p>The vendor JDBC driver must be on the classpath (put it in
 * {@code agents/drivers/gbase8c/libs/}, which {@code agents/.gitignore} ignores).
 * Without the environment variables the whole test is skipped, as in {@code gbase8s/Gbase8sCharacterTypesLiveTest}.
 */
class Gbase8cAgentLiveTest {
    @Test
    @EnabledIfEnvironmentVariable(named = "DBX_TEST_GBASE8C_URL", matches = ".+")
    void drivesMetadataQueryAndSchemaSwitchingAgainstALiveServer() throws Exception {
        String schema = envOr("DBX_TEST_GBASE8C_SCHEMA", "public");
        String suffix = UUID.randomUUID().toString().replace("-", "").substring(0, 8);
        String parent = "dbx_g8c_parent_" + suffix;
        String child = "dbx_g8c_child_" + suffix;
        Gbase8cAgent agent = new Gbase8cAgent();
        agent.connect(new ConnectParams(
            "",
            0,
            envOr("DBX_TEST_GBASE8C_DATABASE", "postgres"),
            System.getenv("DBX_TEST_GBASE8C_USER"),
            System.getenv("DBX_TEST_GBASE8C_PASSWORD"),
            "",
            System.getenv("DBX_TEST_GBASE8C_URL"),
            false
        ));
        List<String> created = new ArrayList<>();
        try (Statement statement = agent.getConnection().createStatement()) {
            try {
                statement.execute("CREATE TABLE " + schema + "." + parent + " (id int PRIMARY KEY, name varchar(20) NOT NULL)");
                created.add(parent);
                statement.execute("CREATE TABLE " + schema + "." + child
                    + " (cid int PRIMARY KEY, pid int REFERENCES " + schema + "." + parent + " (id))");
                created.add(child);
                statement.execute("INSERT INTO " + schema + "." + parent + " VALUES (1, 'one'), (2, 'two')");
                statement.execute("COMMENT ON TABLE " + schema + "." + parent + " IS 'smoke table'");

                // 1. Database list: the driver's getCatalogs() returns only the current database, so the listDatabases override must query pg_database.
                List<String> databases = agent.listDatabases().stream().map(DatabaseInfo::getName).toList();
                Assertions.assertTrue(databases.size() > 1, "expected every database, got " + databases);
                Assertions.assertTrue(databases.contains("postgres"), databases.toString());

                // 2. Schema list: openGauss's built-in system schemas must be filtered out by excludedSchemas.
                List<String> schemas = agent.listSchemas();
                Assertions.assertTrue(schemas.contains(schema), schemas.toString());
                for (String hidden : List.of("dbe_perf", "cstore", "db4ai", "sqladvisor", "pkg_service", "snapshot")) {
                    Assertions.assertFalse(
                        schemas.stream().anyMatch(name -> name.equalsIgnoreCase(hidden)),
                        "system schema leaked: " + hidden + " in " + schemas
                    );
                }

                // 3. Table list: the tableTypes allow-list must keep system objects and index rows out (the default list adds 331 rows).
                List<TableInfo> tables = agent.listTables(schema);
                List<String> names = tables.stream().map(TableInfo::getName).toList();
                Assertions.assertTrue(names.contains(parent) && names.contains(child), names.toString());
                Set<String> types = tables.stream().map(TableInfo::getTable_type).collect(Collectors.toSet());
                Assertions.assertTrue(
                    types.stream().allMatch(type -> "TABLE".equals(type) || "VIEW".equals(type)),
                    "unexpected table types: " + types
                );
                Assertions.assertTrue(
                    tables.stream().noneMatch(table -> table.getName().startsWith("gs_") || table.getName().startsWith("sql_")),
                    "system object leaked: " + names
                );
                Assertions.assertTrue(
                    tables.stream().filter(table -> table.getName().equals(parent)).findFirst().orElseThrow()
                        .getComment().contains("smoke table"),
                    "table comment should come back through REMARKS"
                );

                // 4. Columns / primary keys / indexes / foreign keys
                List<ColumnInfo> columns = agent.getColumns(schema, parent);
                Assertions.assertEquals(List.of("id", "name"), columns.stream().map(ColumnInfo::getName).toList());
                Assertions.assertTrue(
                    columns.stream().filter(column -> column.getName().equals("id")).findFirst().orElseThrow()
                        .getIs_primary_key(),
                    "id should be reported as a primary key column"
                );
                List<IndexInfo> indexes = agent.listIndexes(schema, parent);
                // Observed: the vendor driver's getIndexInfo reports the primary key index as a plain unique index (is_primary=false),
                // which does not match getPrimaryKeys' PK_NAME; the primary key itself comes from the columns' is_primary_key,
                // asserted above. So here we only assert that the index and its columns are listed.
                IndexInfo primaryKeyIndex = indexes.stream()
                    .filter(index -> index.getName().equals(parent + "_pkey"))
                    .findFirst()
                    .orElseThrow(() -> new AssertionError("primary key index missing: " + indexes));
                Assertions.assertEquals(List.of("id"), primaryKeyIndex.getColumns(), indexes.toString());
                Assertions.assertTrue(primaryKeyIndex.getIs_unique(), indexes.toString());
                List<ForeignKeyInfo> foreignKeys = agent.listForeignKeys(schema, child);
                Assertions.assertEquals(1, foreignKeys.size(), foreignKeys.toString());
                Assertions.assertEquals(parent, foreignKeys.get(0).getRef_table(), foreignKeys.toString());

                // 5. Identifier quoting and schema switching: all four compatibility modes (A/B/C/PG) use double quotes + SET search_path.
                Assertions.assertEquals("SET search_path TO \"" + schema + "\"", agent.setSchemaSQL(schema));
                Assertions.assertEquals("\"", agent.getIdentifierQuote());

                // 6. Query execution
                QueryResult result = agent.executeQuery(
                    "SELECT id, name FROM " + schema + "." + parent + " ORDER BY id",
                    null,
                    new ExecuteQueryOptions()
                );
                Assertions.assertEquals(List.of("id", "name"), result.getColumns());
                Assertions.assertEquals(2, result.getRows().size(), result.getRows().toString());

                // 7. Object list (ConfiguredJdbcAgent path; objectSource being off does not affect browsing)
                List<ObjectInfo> objects = agent.listObjects(schema);
                Assertions.assertTrue(
                    objects.stream().anyMatch(object -> object.getName().equals(parent)),
                    objects.toString()
                );

                // 8. Data grid write path: capabilities.tableDataEdit uses executeTransaction
                //    (explicit transaction + Statement.executeUpdate). The driver reports supportsTransactions()=true;
                //    the three DML statements share one commit and return the total affected rows (UPDATE 1 + DELETE 0 + INSERT 1).
                QueryResult write = agent.executeTransaction(
                    List.of(
                        "UPDATE " + schema + "." + parent + " SET name = 'one-updated' WHERE id = 1",
                        "DELETE FROM " + schema + "." + child + " WHERE cid = 99",
                        "INSERT INTO " + schema + "." + child + " VALUES (10, 1)"
                    ),
                    schema
                );
                Assertions.assertEquals(2, write.getAffected_rows(), "update + insert should report 2 affected rows");

                QueryResult reread = agent.executeQuery(
                    "SELECT count(*) FROM " + schema + "." + child,
                    null,
                    new ExecuteQueryOptions()
                );
                Assertions.assertEquals("1", String.valueOf(reread.getRows().get(0).get(0)), reread.getRows().toString());
            } finally {
                Collections.reverse(created);
                for (String name : created) {
                    try (Statement cleanup = agent.getConnection().createStatement()) {
                        cleanup.execute("DROP TABLE IF EXISTS " + schema + "." + name + " CASCADE");
                    } catch (Exception ignored) {
                        // Best-effort cleanup: the smoke database is disposable.
                    }
                }
            }
        } finally {
            agent.disconnect();
        }
    }

    private static String envOr(String name, String fallback) {
        String value = System.getenv(name);
        return value == null || value.isBlank() ? fallback : value;
    }
}
