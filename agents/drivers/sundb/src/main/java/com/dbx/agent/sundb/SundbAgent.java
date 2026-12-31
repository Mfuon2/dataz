package com.dbx.agent.sundb;

import com.dbx.agent.ConfiguredJdbcAgent;
import com.dbx.agent.ColumnInfo;
import com.dbx.agent.DatabaseAgent;
import com.dbx.agent.DdlBuilder;
import com.dbx.agent.ForeignKeyInfo;
import com.dbx.agent.IndexInfo;
import com.dbx.agent.JdbcAgentProfile;
import com.dbx.agent.MetadataListConstraints;
import com.dbx.agent.MultiSessionJsonRpcServer;
import com.dbx.agent.ObjectInfo;
import com.dbx.agent.ObjectSource;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

/**
 * SUNDB Agent。
 *
 * <p>SUNDB is not MySQL-compatible: the server rejects MySQL-specific statements such as
 * {@code SHOW DATABASES} and {@code SHOW INDEX} with 16062 (SQLState 42000), so metadata
 * is read through the vendor JDBC driver's {@link java.sql.DatabaseMetaData} (which internally uses
 * SUNDB's {@code INFORMATION_SCHEMA.DBC_*} views) instead of hand-written MySQL-style
 * information_schema queries. Schema switching uses the driver's {@code SET SCHEMA}.
 */
public final class SundbAgent extends ConfiguredJdbcAgent {
    /** Default port; keep in sync with defaultPort in plugins/connection-types/sundb.yaml. */
    public static final JdbcAgentProfile SUNDB_PROFILE = new JdbcAgentProfile(
        "csii.sundb.jdbc.SundbDriver",
        "jdbc:sundb://{host}:{port}/{database}",
        22581
    ) {
        @Override
        public boolean getCaseInsensitiveTableMetadata() {
            return true;
        }
    };

    public SundbAgent() {
        super(SUNDB_PROFILE);
    }

    @Override
    public List<ColumnInfo> getColumns(String schema, String table) {
        List<ColumnInfo> columns = super.getColumns(schema, table);
        if (columns.stream().anyMatch(column -> DatabaseAgent.nonBlankComment(column.getComment()) == null)) {
            SundbDdlMetadata metadata = new SundbDdlMetadata(requireConnection());
            metadata.fillMissingColumnComments(schema, table, columns);
        }
        return columns;
    }

    @Override
    public String getTableComment(String schema, String table) {
        SundbDdlMetadata metadata = new SundbDdlMetadata(requireConnection());
        String comment = metadata.tableComment(schema, table);
        return comment == null ? super.getTableComment(schema, table) : comment;
    }

    @Override
    protected String renderTableDdl(String schema, String table, List<IndexInfo> indexes, List<ForeignKeyInfo> foreignKeys) {
        return unchecked(() -> {
            SundbDdlMetadata metadata = new SundbDdlMetadata(requireConnection());
            String owner = metadata.resolveSchema(schema);
            List<ColumnInfo> columns = super.getColumns(schema, table);
            String comment = metadata.enrichTable(owner, table, columns, indexes);
            if (comment == null) {
                comment = super.getTableComment(owner, table);
            }
            return DdlBuilder.buildTableDdl(
                owner, table, columns, indexes, foreignKeys, List.of(), false, true, comment, true
            );
        });
    }

    @Override
    public List<ObjectInfo> listObjects(String schema, MetadataListConstraints constraints) {
        MetadataListConstraints scope = MetadataListConstraints.orNone(constraints);
        List<String> kinds = scope.getObjectTypes();
        if (kinds == null || !scope.objectTypeAllowed("SEQUENCE")) {
            return super.listObjects(schema, scope);
        }
        return unchecked(() -> {
            SundbDdlMetadata metadata = new SundbDdlMetadata(requireConnection());
            List<ObjectInfo> objects = new ArrayList<>(metadata.listSequences(metadata.resolveSchema(schema)));
            if (kinds.size() > 1) {
                objects.addAll(super.listObjects(schema, scope.withoutPaging()));
                objects.sort(Comparator.comparing(ObjectInfo::getName));
            }
            return scope.filterObjects(objects);
        });
    }

    @Override
    public ObjectSource getObjectSource(String schema, String name, String objectType) {
        if (!"SEQUENCE".equalsIgnoreCase(objectType)) {
            return super.getObjectSource(schema, name, objectType);
        }
        return unchecked(() -> {
            SundbDdlMetadata metadata = new SundbDdlMetadata(requireConnection());
            return metadata.getSequenceSource(metadata.resolveSchema(schema), name);
        });
    }

    public static void main(String[] args) {
        new MultiSessionJsonRpcServer(SundbAgent::new).run();
    }
}
