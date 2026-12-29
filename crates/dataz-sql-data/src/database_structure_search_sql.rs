use crate::models::connection::DatabaseType;

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseStructureSearchSqlOptions {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub database_type: Option<DatabaseType>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub driver_profile: Option<String>,
    pub database: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub schema: Option<String>,
    pub term: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<usize>,
    /// Dameng's SYS.SYSOBJECTS classification is optional because restricted users may not read it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub classify_dameng_materialized_views: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseStructureSearchSql {
    pub sql: String,
}

pub fn supports_database_structure_search(database_type: Option<DatabaseType>, driver_profile: Option<&str>) -> bool {
    build_database_structure_search_sql(DatabaseStructureSearchSqlOptions {
        database_type,
        driver_profile: driver_profile.map(str::to_string),
        database: "db".to_string(),
        schema: None,
        term: "x".to_string(),
        limit: Some(1),
        classify_dameng_materialized_views: None,
    })
    .is_some()
}

pub fn build_database_structure_search_sql(
    options: DatabaseStructureSearchSqlOptions,
) -> Option<DatabaseStructureSearchSql> {
    let term = clean_term(&options.term);
    if term.is_empty() {
        return None;
    }
    let limit = clamp_limit(options.limit);
    let pattern = like_pattern(&term);
    let pattern_literal = sql_string_literal(&pattern);

    let database_type = options.database_type?;
    let classify_dameng_materialized_views = options.classify_dameng_materialized_views.unwrap_or(true);
    let sql = match database_type {
        DatabaseType::Mysql => {
            mysql_family_structure_search_sql(&options.database, options.schema.as_deref(), &pattern, limit, true)
        }
        DatabaseType::Doris | DatabaseType::StarRocks | DatabaseType::ManticoreSearch | DatabaseType::Goldendb => {
            mysql_family_structure_search_sql(&options.database, options.schema.as_deref(), &pattern, limit, false)
        }
        DatabaseType::Postgres
        | DatabaseType::Kingbase
        | DatabaseType::Highgo
        | DatabaseType::Uxdb
        | DatabaseType::Gbase8c
        | DatabaseType::Vastbase
        | DatabaseType::OpenGauss
        | DatabaseType::Gaussdb
        | DatabaseType::Kwdb
        | DatabaseType::Yashandb
        | DatabaseType::Oscar => {
            postgres_family_structure_search_sql(options.schema.as_deref(), &pattern_literal, limit)
        }
        DatabaseType::Redshift => {
            postgres_family_structure_search_sql(options.schema.as_deref(), &pattern_literal, limit)
        }
        DatabaseType::Sqlite => sqlite_family_structure_search_sql(
            Some(sqlite_search_namespace(&options.database, options.schema.as_deref())),
            &pattern_literal,
            limit,
        ),
        DatabaseType::Turso | DatabaseType::CloudflareD1 | DatabaseType::Rqlite => {
            sqlite_family_structure_search_sql(None, &pattern_literal, limit)
        }
        DatabaseType::ClickHouse => clickhouse_structure_search_sql(&options.database, &pattern_literal, limit),
        DatabaseType::Oracle | DatabaseType::OceanbaseOracle | DatabaseType::Dameng => {
            oracle_family_structure_search_sql(
                options.schema.as_deref(),
                &options.database,
                &pattern_literal,
                limit,
                database_type == DatabaseType::Dameng && classify_dameng_materialized_views,
            )
        }
        DatabaseType::SqlServer => sqlserver_structure_search_sql(options.schema.as_deref(), &pattern_literal, limit),
        // TDengine has no ESCAPE syntax, so the escaping pattern above cannot be reused; build "%term%" separately.
        DatabaseType::Tdengine => {
            tdengine_structure_search_sql(&options.database, &tdengine_like_pattern_literal(&term), limit)
        }
        DatabaseType::Snowflake => snowflake_structure_search_sql(options.schema.as_deref(), &pattern_literal, limit),
        // GBase 8s is its own `Gbase8s` type (Informix-compatible, no information_schema)
        // and falls through to the data search; only MySQL-dialect Gbase 8a takes this path.
        DatabaseType::Gbase => {
            gbase_structure_search_sql(&options.database, options.schema.as_deref(), &pattern, limit)
        }
        DatabaseType::Jdbc if driver_profile_is_mysql(options.driver_profile.as_deref()) => {
            mysql_family_structure_search_sql(&options.database, options.schema.as_deref(), &pattern, limit, false)
        }
        DatabaseType::Jdbc if driver_profile_is_postgres(options.driver_profile.as_deref()) => {
            postgres_family_structure_search_sql(options.schema.as_deref(), &pattern_literal, limit)
        }
        DatabaseType::Jdbc if driver_profile_is_oracle(options.driver_profile.as_deref()) => {
            oracle_family_structure_search_sql(
                options.schema.as_deref(),
                &options.database,
                &pattern_literal,
                limit,
                driver_profile_is_dameng(options.driver_profile.as_deref()) && classify_dameng_materialized_views,
            )
        }
        _ => return None,
    };

    Some(DatabaseStructureSearchSql { sql })
}

fn driver_profile_is_mysql(profile: Option<&str>) -> bool {
    let profile = profile.map(str::trim).unwrap_or("").to_ascii_lowercase();
    profile.contains("mysql")
        || profile.contains("mariadb")
        || profile.contains("doris")
        || profile.contains("selectdb")
        || profile.contains("starrocks")
        || profile.contains("gbase8a")
}

fn driver_profile_is_postgres(profile: Option<&str>) -> bool {
    let profile = profile.map(str::trim).unwrap_or("").to_ascii_lowercase();
    profile.contains("postgres") || profile.contains("kingbase") || profile.contains("opengauss")
}

fn driver_profile_is_dameng(profile: Option<&str>) -> bool {
    let profile = profile.map(str::trim).unwrap_or("").to_ascii_lowercase();
    profile.contains("dameng") || profile.contains("dm")
}

fn driver_profile_is_oracle(profile: Option<&str>) -> bool {
    let profile = profile.map(str::trim).unwrap_or("").to_ascii_lowercase();
    profile.contains("oracle") || profile.contains("dameng") || profile.contains("dm")
}

fn mysql_family_structure_search_sql(
    database: &str,
    schema: Option<&str>,
    pattern: &str,
    limit: usize,
    include_object_type: bool,
) -> String {
    let columns_source = if include_object_type {
        "information_schema.COLUMNS AS c LEFT JOIN information_schema.TABLES AS t \
         ON t.TABLE_SCHEMA = c.TABLE_SCHEMA AND t.TABLE_NAME = c.TABLE_NAME"
    } else {
        "information_schema.COLUMNS AS c"
    };
    let column_object_type = if include_object_type {
        ", CASE WHEN t.TABLE_TYPE IN ('VIEW', 'SYSTEM VIEW') THEN 'VIEW' \
         WHEN t.TABLE_TYPE IN ('MATERIALIZED VIEW', 'MATERIALIZED_VIEW') THEN 'MATERIALIZED_VIEW' ELSE 'TABLE' END AS object_type"
    } else {
        ""
    };
    let table_object_type = if include_object_type { ", 'TABLE' AS object_type" } else { "" };
    let schema = schema.filter(|value| !value.trim().is_empty()).unwrap_or(database);
    let string_literal = if include_object_type { mysql_metadata_string } else { sql_string_literal };
    let schema_literal = string_literal(schema);
    let pattern_literal = string_literal(pattern);
    let comment_match = format!(" OR LOWER(COLUMN_COMMENT) LIKE LOWER({}) ESCAPE '~'", pattern_literal);
    let system_schemas = "NOT IN ('information_schema', 'mysql', 'performance_schema', 'sys')";
    // The table-comment branch has its own limit so field hits filling the shared LIMIT cannot crowd out table-comment hits.
    let table_limit = table_comment_search_limit(limit);
    // Structure search covers two kinds of hits: "column name / column comment" and "table comment":
    // column hits come from information_schema.COLUMNS, table-comment hits from information_schema.TABLES;
    // each branch is limited in its own subquery, then merged with UNION ALL and sorted together; table-level hit rows have column_name NULL.
    format!(
        "SELECT * FROM ( \
         SELECT c.TABLE_SCHEMA AS object_schema, c.TABLE_NAME AS object_name, c.COLUMN_NAME AS column_name, \
         c.COLUMN_COMMENT AS column_comment, NULL AS table_comment{column_object_type} \
         FROM {columns_source} \
         WHERE (LOWER(COLUMN_NAME) LIKE LOWER({}) ESCAPE '~'{}) \
         AND c.TABLE_SCHEMA = {schema_literal} \
         AND c.TABLE_SCHEMA {system_schemas} \
         ORDER BY object_schema, object_name, column_name \
         LIMIT {limit} ) AS field_hits \
         UNION ALL \
         SELECT * FROM ( \
         SELECT TABLE_SCHEMA AS object_schema, TABLE_NAME AS object_name, NULL AS column_name, \
         NULL AS column_comment, TABLE_COMMENT AS table_comment{table_object_type} \
         FROM information_schema.TABLES \
         WHERE TABLE_TYPE = 'BASE TABLE' \
         AND LOWER(COALESCE(TABLE_COMMENT, '')) LIKE LOWER({}) ESCAPE '~' \
         AND TABLE_SCHEMA = {schema_literal} \
         AND TABLE_SCHEMA {system_schemas} \
         ORDER BY object_schema, object_name \
         LIMIT {table_limit} ) AS table_hits \
         ORDER BY object_schema, object_name, column_name \
         LIMIT {total_limit}",
        pattern_literal,
        comment_match,
        pattern_literal,
        limit = limit,
        table_limit = table_limit,
        total_limit = limit + table_limit,
    )
}

fn mysql_metadata_string(value: &str) -> String {
    // Hex avoids backslash escaping differences when NO_BACKSLASH_ESCAPES changes.
    let mut literal = String::from("CONVERT(X'");
    for byte in value.bytes() {
        use std::fmt::Write;
        let _ = write!(literal, "{byte:02x}");
    }
    literal.push_str("' USING utf8mb4)");
    literal
}

fn postgres_family_structure_search_sql(schema: Option<&str>, pattern_literal: &str, limit: usize) -> String {
    let schema_filter = if let Some(schema) = schema.filter(|value| !value.trim().is_empty()) {
        format!(" AND n.nspname = {}", sql_string_literal(schema))
    } else {
        " AND n.nspname NOT IN ('pg_catalog', 'information_schema')".to_string()
    };
    // The table-comment branch has its own limit so field hits filling the shared LIMIT cannot crowd out table-comment hits.
    let table_limit = table_comment_search_limit(limit);
    format!(
        "SELECT * FROM ( \
         SELECT n.nspname AS object_schema, c.relname AS object_name, a.attname AS column_name, \
         d.description AS column_comment, NULL AS table_comment, \
         CASE c.relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED_VIEW' ELSE 'TABLE' END AS object_type \
         FROM pg_catalog.pg_attribute a \
         JOIN pg_catalog.pg_class c ON c.oid = a.attrelid \
         JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace \
         LEFT JOIN pg_catalog.pg_description d ON d.objoid = c.oid AND d.objsubid = a.attnum \
         WHERE a.attnum > 0 AND NOT a.attisdropped \
         AND c.relkind IN ('r', 'v', 'm', 'f', 'p') \
         {schema_filter} \
         AND (LOWER(a.attname::text) LIKE LOWER({pattern}) ESCAPE '~' \
              OR LOWER(COALESCE(d.description, '')) LIKE LOWER({pattern}) ESCAPE '~') \
         ORDER BY object_schema, object_name, column_name \
         LIMIT {limit} ) AS field_hits \
         UNION ALL \
         SELECT * FROM ( \
         SELECT n.nspname AS object_schema, c.relname AS object_name, NULL AS column_name, \
         NULL AS column_comment, d.description AS table_comment, \
         CASE c.relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED_VIEW' ELSE 'TABLE' END AS object_type \
         FROM pg_catalog.pg_class c \
         JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace \
         JOIN pg_catalog.pg_description d ON d.objoid = c.oid AND d.objsubid = 0 \
         WHERE c.relkind IN ('r', 'v', 'm', 'f', 'p') \
         {schema_filter} \
         AND LOWER(COALESCE(d.description, '')) LIKE LOWER({pattern}) ESCAPE '~' \
         ORDER BY object_schema, object_name \
         LIMIT {table_limit} ) AS table_hits \
         ORDER BY object_schema, object_name, column_name \
         LIMIT {total_limit}",
        schema_filter = schema_filter,
        pattern = pattern_literal,
        limit = limit,
        table_limit = table_limit,
        total_limit = limit + table_limit,
    )
}

fn sqlite_family_structure_search_sql(namespace: Option<&str>, pattern_literal: &str, limit: usize) -> String {
    let (catalog, pragma_namespace) = match namespace {
        Some(namespace) => (
            format!("\"{}\".sqlite_schema", namespace.replace('"', "\"\"")),
            format!(", {}", sql_string_literal(namespace)),
        ),
        None => ("sqlite_schema".to_string(), String::new()),
    };
    format!(
        "SELECT {object_schema} AS object_schema, m.name AS object_name, p.name AS column_name, NULL AS column_comment, \
         CASE m.type WHEN 'view' THEN 'VIEW' ELSE 'TABLE' END AS object_type \
         FROM {catalog} AS m, pragma_table_info(m.name{pragma_namespace}) AS p \
         WHERE m.type IN ('table', 'view') \
         AND m.name NOT LIKE 'sqlite_%' \
         AND LOWER(p.name) LIKE LOWER({pattern}) ESCAPE '~' \
         ORDER BY m.name, p.cid \
         LIMIT {limit}",
        object_schema = namespace.map(sql_string_literal).unwrap_or_else(|| "''".to_string()),
        pattern = pattern_literal,
        limit = limit,
    )
}

// Mirrors the driver's connection-free sqlite_schema_name fallback. Explicit schemas
// are namespaces (including attached aliases resembling filenames); database may
// still be a legacy file path. No driver dependency is needed in the SQL layer.
fn sqlite_search_namespace<'a>(database: &'a str, schema: Option<&'a str>) -> &'a str {
    if let Some(schema) = schema.map(str::trim).filter(|value| !value.is_empty()) {
        return schema;
    }
    let value = database.trim();
    let lower = value.to_ascii_lowercase();
    let path = lower.split(['?', '#']).next().unwrap_or(&lower);
    if value.is_empty()
        || lower == ":memory:"
        || lower.starts_with("file:")
        || lower.starts_with("sqlite:")
        || value.contains('/')
        || value.contains('\\')
        || path.ends_with(".db")
        || path.ends_with(".db3")
        || path.ends_with(".sqlite")
        || path.ends_with(".sqlite3")
    {
        "main"
    } else {
        value
    }
}

fn clickhouse_structure_search_sql(database: &str, pattern_literal: &str, limit: usize) -> String {
    // ClickHouse ORDER BY/LIMIT applies only to the nearest SELECT, so besides sorting and limiting each branch,
    // the UNION result is wrapped in a subquery for the overall sort and total limit.
    // Empty strings stand in for NULL here to avoid type compatibility problems with Nullable(Nothing) in the UNION.
    let table_limit = table_comment_search_limit(limit);
    format!(
        "SELECT * FROM ( \
         SELECT * FROM ( \
         SELECT c.database AS object_schema, c.table AS object_name, c.name AS column_name, \
         c.comment AS column_comment, '' AS table_comment, \
         CASE WHEN t.engine = 'MaterializedView' THEN 'MATERIALIZED_VIEW' \
         WHEN position(t.engine, 'View') > 0 THEN 'VIEW' ELSE 'TABLE' END AS object_type \
         FROM system.columns c LEFT JOIN system.tables t ON t.database = c.database AND t.name = c.table \
         WHERE c.database = {db} \
         AND (lower(c.name) LIKE lower({pattern}) OR lower(c.comment) LIKE lower({pattern})) \
         ORDER BY object_schema, object_name, column_name \
         LIMIT {limit} ) \
         UNION ALL \
         SELECT * FROM ( \
         SELECT database AS object_schema, name AS object_name, '' AS column_name, \
         '' AS column_comment, comment AS table_comment, \
         CASE WHEN engine = 'MaterializedView' THEN 'MATERIALIZED_VIEW' \
         WHEN position(engine, 'View') > 0 THEN 'VIEW' ELSE 'TABLE' END AS object_type \
         FROM system.tables \
         WHERE database = {db} \
         AND lower(COALESCE(comment, '')) LIKE lower({pattern}) \
         ORDER BY object_schema, object_name \
         LIMIT {table_limit} ) \
         ) ORDER BY object_schema, object_name, column_name \
         LIMIT {total_limit}",
        db = sql_string_literal(database),
        pattern = pattern_literal,
        limit = limit,
        table_limit = table_limit,
        total_limit = limit + table_limit,
    )
}

fn oracle_object_type_sql(alias: &str, is_dameng: bool) -> String {
    // DM8 can report materialized views as VIEW and does not expose ALL_MVIEWS.
    // Use the same schema-qualified SYSOBJECTS predicate as the Dameng agent.
    let materialized_view = if is_dameng {
        "(o.OBJECT_TYPE = 'MATERIALIZED VIEW' OR (o.OBJECT_TYPE = 'VIEW' AND EXISTS (\
         SELECT 1 FROM SYS.SYSOBJECTS mv JOIN SYS.SYSOBJECTS s ON s.ID = mv.SCHID AND s.TYPE$ = 'SCH' \
         WHERE s.NAME = o.OWNER AND mv.NAME = o.OBJECT_NAME AND mv.TYPE$ = 'SCHOBJ' \
         AND mv.SUBTYPE$ = 'VIEW' AND (mv.INFO1 & 0x200) > 0)))"
    } else {
        "o.OBJECT_TYPE = 'MATERIALIZED VIEW'"
    };
    format!(
        "CASE WHEN EXISTS (SELECT 1 FROM ALL_OBJECTS o WHERE o.OWNER = {alias}.OWNER AND o.OBJECT_NAME = {alias}.TABLE_NAME AND {materialized_view}) THEN 'MATERIALIZED_VIEW' \
         WHEN EXISTS (SELECT 1 FROM ALL_OBJECTS o WHERE o.OWNER = {alias}.OWNER AND o.OBJECT_NAME = {alias}.TABLE_NAME AND o.OBJECT_TYPE = 'VIEW') THEN 'VIEW' ELSE 'TABLE' END"
    )
}

fn oracle_family_structure_search_sql(
    schema: Option<&str>,
    database: &str,
    pattern_literal: &str,
    limit: usize,
    is_dameng: bool,
) -> String {
    let owner = schema.filter(|value| !value.trim().is_empty()).unwrap_or(database);
    let owner_literal = sql_string_literal(owner);
    let name_expr = "LOWER(c.COLUMN_NAME)";
    // The table-comment branch has its own limit; Oracle ROWNUM must apply outside the sorted subquery, so each branch sorts first and then takes the top N.
    let table_limit = table_comment_search_limit(limit);
    format!(
        "SELECT * FROM ( \
         SELECT * FROM ( \
         SELECT c.OWNER AS object_schema, c.TABLE_NAME AS object_name, c.COLUMN_NAME AS column_name, m.COMMENTS AS column_comment \
         , CAST(NULL AS VARCHAR2(4000)) AS table_comment, \
         {column_type} AS object_type \
         FROM ALL_TAB_COLUMNS c \
         LEFT JOIN ALL_COL_COMMENTS m ON c.OWNER = m.OWNER AND c.TABLE_NAME = m.TABLE_NAME AND c.COLUMN_NAME = m.COLUMN_NAME \
         WHERE c.OWNER = {owner} \
         AND ({name_expr} LIKE LOWER({pattern}) ESCAPE '~' OR LOWER(COALESCE(m.COMMENTS, '')) LIKE LOWER({pattern}) ESCAPE '~') \
         ORDER BY 1, 2, 3) WHERE ROWNUM <= {limit} \
         UNION ALL \
         SELECT * FROM ( \
         SELECT t.OWNER AS object_schema, t.TABLE_NAME AS object_name, CAST(NULL AS VARCHAR2(128)) AS column_name \
         , CAST(NULL AS VARCHAR2(4000)) AS column_comment, t.COMMENTS AS table_comment, \
         {table_type} AS object_type \
         FROM ALL_TAB_COMMENTS t \
         WHERE t.OWNER = {owner} \
         AND LOWER(COALESCE(t.COMMENTS, '')) LIKE LOWER({pattern}) ESCAPE '~' \
         ORDER BY 1, 2) WHERE ROWNUM <= {table_limit} \
         ORDER BY 1, 2, 3) WHERE ROWNUM <= {total_limit}",
        owner = owner_literal,
        column_type = oracle_object_type_sql("c", is_dameng),
        table_type = oracle_object_type_sql("t", is_dameng),
        name_expr = name_expr,
        pattern = pattern_literal,
        limit = limit,
        table_limit = table_limit,
        total_limit = limit + table_limit,
    )
}

fn sqlserver_structure_search_sql(schema: Option<&str>, pattern_literal: &str, limit: usize) -> String {
    let schema_filter = if let Some(schema) = schema.filter(|value| !value.trim().is_empty()) {
        format!(" AND c.TABLE_SCHEMA = {}", sql_string_literal(schema))
    } else {
        " AND c.TABLE_SCHEMA NOT IN ('sys', 'INFORMATION_SCHEMA')".to_string()
    };
    // SQL Server TOP cannot apply to a single UNION branch, so each branch takes TOP inside a subquery,
    // then the outer query sorts the union and takes the total TOP.
    let sys_schema_filter = if let Some(schema) = schema.filter(|value| !value.trim().is_empty()) {
        format!(" AND s.name = {}", sql_string_literal(schema))
    } else {
        " AND s.name NOT IN ('sys', 'INFORMATION_SCHEMA')".to_string()
    };
    let table_limit = table_comment_search_limit(limit);
    format!(
        "SELECT TOP {total_limit} * FROM ( \
         SELECT * FROM ( \
         SELECT TOP {limit} * FROM ( \
         SELECT c.TABLE_SCHEMA AS object_schema, c.TABLE_NAME AS object_name, c.COLUMN_NAME AS column_name, \
         CAST(ep.value AS NVARCHAR(4000)) AS column_comment, CAST(NULL AS NVARCHAR(4000)) AS table_comment, \
         CASE WHEN EXISTS (SELECT 1 FROM INFORMATION_SCHEMA.TABLES it WHERE it.TABLE_SCHEMA = c.TABLE_SCHEMA AND it.TABLE_NAME = c.TABLE_NAME AND it.TABLE_TYPE = 'VIEW') THEN 'VIEW' ELSE 'TABLE' END AS object_type \
         FROM INFORMATION_SCHEMA.COLUMNS c \
         LEFT JOIN sys.tables t ON t.name = c.TABLE_NAME AND SCHEMA_NAME(t.schema_id) = c.TABLE_SCHEMA \
         LEFT JOIN sys.columns sc ON sc.object_id = t.object_id AND sc.name = c.COLUMN_NAME \
         LEFT JOIN sys.extended_properties ep ON ep.major_id = sc.object_id AND ep.minor_id = sc.column_id AND ep.name = 'MS_Description' \
         WHERE (LOWER(c.COLUMN_NAME) LIKE LOWER({pattern}) ESCAPE '~' \
                OR LOWER(COALESCE(CAST(ep.value AS NVARCHAR(4000)), '')) LIKE LOWER({pattern}) ESCAPE '~') \
         {schema_filter} \
         ) AS field_rows ORDER BY object_schema, object_name, column_name ) AS field_hits \
         UNION ALL \
         SELECT * FROM ( \
         SELECT TOP {table_limit} * FROM ( \
         SELECT s.name AS object_schema, o.name AS object_name, CAST(NULL AS NVARCHAR(128)) AS column_name, \
         CAST(NULL AS NVARCHAR(4000)) AS column_comment, CAST(tep.value AS NVARCHAR(4000)) AS table_comment, \
         CASE o.type WHEN 'V' THEN 'VIEW' ELSE 'TABLE' END AS object_type \
         FROM sys.objects o \
         JOIN sys.schemas s ON s.schema_id = o.schema_id \
         JOIN sys.extended_properties tep ON tep.major_id = o.object_id AND tep.minor_id = 0 AND tep.name = 'MS_Description' \
         WHERE o.type IN ('U', 'V') \
         {sys_schema_filter} \
         AND LOWER(COALESCE(CAST(tep.value AS NVARCHAR(4000)), '')) LIKE LOWER({pattern}) ESCAPE '~' \
         ) AS table_rows ORDER BY object_schema, object_name ) AS table_hits \
         ) AS r ORDER BY r.object_schema, r.object_name, r.column_name",
        total_limit = limit + table_limit,
        limit = limit,
        table_limit = table_limit,
        pattern = pattern_literal,
        schema_filter = schema_filter,
        sys_schema_filter = sys_schema_filter,
    )
}

fn tdengine_structure_search_sql(database: &str, pattern_literal: &str, limit: usize) -> String {
    // TDengine table comments come from information_schema.ins_tables (normal tables/subtables) and ins_stables (supertables).
    // Three TDengine syntax constraints apply here:
    // 1. LIMIT may only appear on a complete query_expression (top-level statement or parenthesized subquery); bare UNION branches
    //    cannot carry their own LIMIT, so every branch is written as a `( SELECT ... LIMIT n )` subquery;
    // 2. there is no ESCAPE clause, so %/_ cannot be escaped and the pattern is "%term%" as-is (%/_ act as wildcards);
    //    exact matching is done by a second filter on the frontend, to avoid over-trimming real hits;
    // 3. ins_columns has no note column and TDengine has no column comments, so column hits match col_name only.
    let table_limit = table_comment_search_limit(limit);
    let db = sql_string_literal(database);
    format!(
        "( SELECT db_name AS object_schema, table_name AS object_name, col_name AS column_name, \
         '' AS column_comment, '' AS table_comment, 'TABLE' AS object_type \
         FROM information_schema.ins_columns \
         WHERE db_name = {db} AND LOWER(col_name) LIKE {pattern} \
         LIMIT {limit} ) \
         UNION ALL \
         ( SELECT db_name AS object_schema, table_name AS object_name, '' AS column_name, \
         '' AS column_comment, table_comment AS table_comment, 'TABLE' AS object_type \
         FROM information_schema.ins_tables \
         WHERE db_name = {db} AND table_comment IS NOT NULL AND LOWER(table_comment) LIKE {pattern} \
         LIMIT {table_limit} ) \
         UNION ALL \
         ( SELECT db_name AS object_schema, stable_name AS object_name, '' AS column_name, \
         '' AS column_comment, table_comment AS table_comment, 'TABLE' AS object_type \
         FROM information_schema.ins_stables \
         WHERE db_name = {db} AND table_comment IS NOT NULL AND LOWER(table_comment) LIKE {pattern} \
         LIMIT {table_limit} ) \
         ORDER BY object_schema, object_name, column_name \
         LIMIT {total_limit}",
        db = db,
        pattern = pattern_literal,
        limit = limit,
        table_limit = table_limit,
        total_limit = limit + table_limit,
    )
}

/// TDengine LIKE has no ESCAPE clause, so `%`/`_` cannot be escaped; the `%term%` pattern is used directly
/// with `%`/`_` as wildcards. Exact matching is a second filter on the frontend, so terms with wildcards are not mistaken for exact substrings.
fn tdengine_like_pattern_literal(term: &str) -> String {
    sql_string_literal(&format!("%{}%", clean_term(term).to_ascii_lowercase()))
}

fn snowflake_structure_search_sql(schema: Option<&str>, pattern_literal: &str, limit: usize) -> String {
    let schema_filter = if let Some(schema) = schema.filter(|value| !value.trim().is_empty()) {
        format!(" AND table_schema = {}", sql_string_literal(schema))
    } else {
        String::new()
    };
    // The table-comment branch has its own limit so field hits filling the shared LIMIT cannot crowd out table-comment hits.
    let table_limit = table_comment_search_limit(limit);
    format!(
        "SELECT * FROM ( \
         SELECT table_schema AS object_schema, table_name AS object_name, column_name AS column_name, \
         comment AS column_comment, NULL AS table_comment, \
         COALESCE((SELECT MAX(CASE t.table_type WHEN 'VIEW' THEN 'VIEW' WHEN 'MATERIALIZED VIEW' THEN 'MATERIALIZED_VIEW' ELSE 'TABLE' END) \
         FROM information_schema.tables t WHERE t.table_catalog = c.table_catalog AND t.table_schema = c.table_schema AND t.table_name = c.table_name), 'TABLE') AS object_type \
         FROM information_schema.columns c \
         WHERE (LOWER(column_name) LIKE LOWER({pattern}) ESCAPE '~' OR LOWER(COALESCE(comment, '')) LIKE LOWER({pattern}) ESCAPE '~') \
         {schema_filter} \
         ORDER BY object_schema, object_name, column_name \
         LIMIT {limit} ) AS field_hits \
         UNION ALL \
         SELECT * FROM ( \
         SELECT table_schema AS object_schema, table_name AS object_name, NULL AS column_name, \
         NULL AS column_comment, comment AS table_comment, \
         CASE table_type WHEN 'VIEW' THEN 'VIEW' WHEN 'MATERIALIZED VIEW' THEN 'MATERIALIZED_VIEW' ELSE 'TABLE' END AS object_type \
         FROM information_schema.tables \
         WHERE LOWER(COALESCE(comment, '')) LIKE LOWER({pattern}) ESCAPE '~' \
         {schema_filter} \
         ORDER BY object_schema, object_name \
         LIMIT {table_limit} ) AS table_hits \
         ORDER BY object_schema, object_name, column_name \
         LIMIT {total_limit}",
        pattern = pattern_literal,
        schema_filter = schema_filter,
        limit = limit,
        table_limit = table_limit,
        total_limit = limit + table_limit,
    )
}

fn gbase_structure_search_sql(database: &str, schema: Option<&str>, pattern: &str, limit: usize) -> String {
    let database = if database.trim().is_empty() { "gbase" } else { database };
    mysql_family_structure_search_sql(database, schema, pattern, limit, false)
}

fn clean_term(term: &str) -> String {
    term.trim().to_string()
}

fn clamp_limit(limit: Option<usize>) -> usize {
    limit.unwrap_or(200).clamp(1, 5000)
}

/// Separate result budget for table-level comment hits.
///
/// Structure search puts "column hits" and "table-comment hits" in the same UNION; if they shared one LIMIT,
/// many column hits would push table-comment hits out of the sort (matching DBeaver's per-object-type budgets).
/// The table-comment branch reserves 1/4 of the total limit (at least 1); column hits can still use the full limit,
/// and the outer cap is the sum of both, so table-comment hits are never crowded out.
fn table_comment_search_limit(limit: usize) -> usize {
    (limit / 4).max(1)
}

fn sql_string_literal(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

fn like_pattern(term: &str) -> String {
    let mut pattern = String::from("%");
    for ch in clean_term(term).to_ascii_lowercase().chars() {
        if matches!(ch, '~' | '%' | '_') {
            pattern.push('~');
        }
        pattern.push(ch);
    }
    pattern.push('%');
    pattern
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sqlite_structure_search_scopes_catalog_and_pragma() {
        use sqlparser::{dialect::SQLiteDialect, parser::Parser};

        for (database, schema, namespace) in [
            ("main", None, "main"),
            ("analytics", None, "analytics"),
            ("main", Some("analytics"), "analytics"),
            ("analytics", Some(" "), "analytics"),
            ("", None, "main"),
            (" ", Some(""), "main"),
            ("/tmp/app.sqlite", None, "main"),
            ("C:\\data\\app.db", None, "main"),
            ("file:app.db?mode=ro", None, "main"),
            (":memory:", None, "main"),
            ("app.db3", None, "main"),
            ("sqlite:app.sqlite3", None, "main"),
            ("main", Some("analytics.db"), "analytics.db"),
            ("odd\"alias'", None, "odd\"alias'"),
            ("main", Some("odd\"alias'"), "odd\"alias'"),
        ] {
            let sql = build_database_structure_search_sql(DatabaseStructureSearchSqlOptions {
                database_type: Some(DatabaseType::Sqlite),
                driver_profile: None,
                database: database.to_string(),
                schema: schema.map(str::to_string),
                term: "field".to_string(),
                limit: Some(40),
                classify_dameng_materialized_views: None,
            })
            .unwrap()
            .sql;
            let catalog = format!("FROM \"{}\".sqlite_schema AS m", namespace.replace('"', "\"\""));
            let pragma = format!("pragma_table_info(m.name, {}) AS p", sql_string_literal(namespace));
            assert!(sql.contains(&catalog), "{sql}");
            assert!(sql.contains(&pragma), "{sql}");
            Parser::parse_sql(&SQLiteDialect {}, &sql).unwrap();
        }
    }

    #[test]
    fn remote_sqlite_structure_search_preserves_unqualified_sql() {
        for database_type in [DatabaseType::Turso, DatabaseType::CloudflareD1, DatabaseType::Rqlite] {
            let sql = build_database_structure_search_sql(DatabaseStructureSearchSqlOptions {
                database_type: Some(database_type),
                driver_profile: None,
                database: "https://server.example/db".to_string(),
                schema: Some("remote-id".to_string()),
                term: "field".to_string(),
                limit: Some(40),
                classify_dameng_materialized_views: None,
            })
            .unwrap()
            .sql;
            assert!(sql.contains("FROM sqlite_schema AS m, pragma_table_info(m.name) AS p"));
            assert!(!sql.contains("server.example"));
            assert!(!sql.contains("remote-id"));
        }
    }

    #[test]
    fn structure_search_preserves_object_types_in_every_union_branch() {
        use sqlparser::ast::{SelectItem, SetExpr, Statement};
        use sqlparser::dialect::GenericDialect;
        use sqlparser::parser::Parser;

        fn check_projection(body: &SetExpr, expected_width: usize) {
            match body {
                SetExpr::Query(query) => check_projection(&query.body, expected_width),
                SetExpr::SetOperation { left, right, .. } => {
                    check_projection(left, expected_width);
                    check_projection(right, expected_width);
                }
                SetExpr::Select(select) => {
                    if select.projection.len() == 1 {
                        for table in &select.from {
                            if let sqlparser::ast::TableFactor::Derived { subquery, .. } = &table.relation {
                                check_projection(&subquery.body, expected_width);
                            }
                        }
                    } else {
                        assert_eq!(select.projection.len(), expected_width);
                        assert!(
                            matches!(select.projection.last(), Some(SelectItem::ExprWithAlias { alias, .. }) if alias.value == "object_type")
                        );
                    }
                }
                other => panic!("unexpected query body: {other:?}"),
            }
        }

        for (database_type, marker, branches) in [
            (DatabaseType::Mysql, "t.TABLE_TYPE IN ('VIEW', 'SYSTEM VIEW')", 2),
            (DatabaseType::Postgres, "WHEN 'm' THEN 'MATERIALIZED_VIEW'", 2),
            (DatabaseType::Sqlite, "CASE m.type WHEN 'view' THEN 'VIEW'", 1),
            (DatabaseType::ClickHouse, "engine = 'MaterializedView'", 2),
            (DatabaseType::Oracle, "o.OBJECT_TYPE = 'MATERIALIZED VIEW'", 2),
            (DatabaseType::SqlServer, "it.TABLE_TYPE = 'VIEW'", 2),
            (DatabaseType::Snowflake, "WHEN 'MATERIALIZED VIEW' THEN 'MATERIALIZED_VIEW'", 2),
            (DatabaseType::Tdengine, "'TABLE' AS object_type", 3),
        ] {
            let sql = build_database_structure_search_sql(DatabaseStructureSearchSqlOptions {
                database_type: Some(database_type),
                driver_profile: None,
                database: "app".to_string(),
                schema: Some("public".to_string()),
                term: "email".to_string(),
                limit: Some(40),
                classify_dameng_materialized_views: None,
            })
            .unwrap()
            .sql;
            assert!(sql.contains(marker), "{database_type:?}: {sql}");
            assert_eq!(sql.matches("AS object_type").count(), branches, "{database_type:?}");
            let statements = Parser::parse_sql(&GenericDialect {}, &sql)
                .unwrap_or_else(|err| panic!("{database_type:?}: {err}: {sql}"));
            let Statement::Query(query) = &statements[0] else { panic!("expected query") };
            check_projection(&query.body, if database_type == DatabaseType::Sqlite { 5 } else { 6 });
        }
    }

    #[test]
    fn mysql_structure_search_uses_information_schema() {
        let query = build_database_structure_search_sql(DatabaseStructureSearchSqlOptions {
            database_type: Some(DatabaseType::Mysql),
            driver_profile: None,
            database: "app".to_string(),
            schema: None,
            term: "email".to_string(),
            limit: Some(50),
            classify_dameng_materialized_views: None,
        })
        .unwrap();
        assert!(query.sql.contains("information_schema.COLUMNS"));
        assert!(query.sql.contains("COLUMN_NAME"));
        assert!(query.sql.contains("COLUMN_COMMENT"));
        assert!(query.sql.contains("LIMIT 50"));
    }

    #[test]
    fn dameng_structure_search_uses_oracle_catalog() {
        let query = build_database_structure_search_sql(DatabaseStructureSearchSqlOptions {
            database_type: Some(DatabaseType::Dameng),
            driver_profile: None,
            database: "SYSDBA".to_string(),
            schema: Some("APP".to_string()),
            term: "user".to_string(),
            limit: Some(20),
            classify_dameng_materialized_views: None,
        })
        .unwrap();
        assert!(query.sql.contains("ALL_TAB_COLUMNS"));
        assert!(query.sql.contains("ALL_COL_COMMENTS"));
        assert!(query.sql.contains("ROWNUM <= 20"));
    }

    #[test]
    fn unsupported_engine_returns_none() {
        assert_eq!(
            build_database_structure_search_sql(DatabaseStructureSearchSqlOptions {
                database_type: Some(DatabaseType::Redis),
                driver_profile: None,
                database: "0".to_string(),
                schema: None,
                term: "key".to_string(),
                limit: None,
                classify_dameng_materialized_views: None,
            }),
            None
        );
    }

    #[test]
    fn supports_flag_matches_builder() {
        assert!(supports_database_structure_search(Some(DatabaseType::Mysql), None));
        assert!(!supports_database_structure_search(Some(DatabaseType::Redis), None));
    }

    #[test]
    fn dropped_engines_return_none() {
        for database_type in [
            DatabaseType::Cassandra,
            DatabaseType::Informix,
            DatabaseType::Iris,
            DatabaseType::Hive,
            DatabaseType::Spark,
            DatabaseType::Impala,
            DatabaseType::Kyuubi,
            DatabaseType::Exasol,
            DatabaseType::Vertica,
            DatabaseType::Db2,
            DatabaseType::Firebird,
            DatabaseType::SapHana,
            DatabaseType::Teradata,
            DatabaseType::Databend,
            DatabaseType::Questdb,
            DatabaseType::PrestoSql,
            DatabaseType::Trino,
        ] {
            assert_eq!(
                build_database_structure_search_sql(DatabaseStructureSearchSqlOptions {
                    database_type: Some(database_type),
                    driver_profile: None,
                    database: "app".to_string(),
                    schema: None,
                    term: "col".to_string(),
                    limit: Some(10),
                    classify_dameng_materialized_views: None,
                }),
                None,
                "expected no SQL for {:?}",
                database_type
            );
            assert!(
                !supports_database_structure_search(Some(database_type), None),
                "supports should be false for {:?}",
                database_type
            );
        }
    }

    #[test]
    fn gbase_search_uses_the_connected_database_and_drops_gbase8s() {
        let query = build_database_structure_search_sql(DatabaseStructureSearchSqlOptions {
            database_type: Some(DatabaseType::Gbase),
            driver_profile: None,
            database: "app".to_string(),
            schema: None,
            term: "email".to_string(),
            limit: Some(10),
            classify_dameng_materialized_views: None,
        })
        .unwrap();
        assert!(
            query.sql.contains("TABLE_SCHEMA = 'app'"),
            "gbase must filter by the connected database, not a fixed literal"
        );
        assert!(!query.sql.contains("'gbase'"));

        assert_eq!(
            build_database_structure_search_sql(DatabaseStructureSearchSqlOptions {
                database_type: Some(DatabaseType::Gbase8s),
                driver_profile: None,
                database: "app".to_string(),
                schema: None,
                term: "email".to_string(),
                limit: Some(10),
                classify_dameng_materialized_views: None,
            }),
            None,
            "GBase 8s is Informix-compatible and must fall back to data search"
        );
    }

    #[test]
    fn structure_search_includes_table_comment_branch() {
        // Table-comment hits must come back together with column hits: the MySQL family adds an information_schema.TABLES branch.
        let query = build_database_structure_search_sql(DatabaseStructureSearchSqlOptions {
            database_type: Some(DatabaseType::Mysql),
            driver_profile: None,
            database: "app".to_string(),
            schema: None,
            term: "order".to_string(),
            limit: Some(80),
            classify_dameng_materialized_views: None,
        })
        .unwrap();
        assert!(query.sql.contains("UNION ALL"));
        assert!(query.sql.contains("information_schema.TABLES"));
        assert!(query.sql.contains("TABLE_COMMENT AS table_comment"));
        assert!(query.sql.contains("LIMIT 80"));
        // In the MySQL family a view's TABLE_COMMENT in information_schema.TABLES is the literal 'VIEW',
        // so filter on BASE TABLE; otherwise searching for anything containing "view" would report every view as a table-level hit.
        assert!(query.sql.contains("TABLE_TYPE = 'BASE TABLE'"));
    }

    #[test]
    fn sqlserver_structure_search_hoists_top_outside_union() {
        // SQL Server TOP cannot apply to a single UNION branch: each branch takes TOP in a subquery,
        // and the outer query takes the total TOP over the union (30 + 30/4 = 37).
        let query = build_database_structure_search_sql(DatabaseStructureSearchSqlOptions {
            database_type: Some(DatabaseType::SqlServer),
            driver_profile: None,
            database: "app".to_string(),
            schema: None,
            term: "name".to_string(),
            limit: Some(30),
            classify_dameng_materialized_views: None,
        })
        .unwrap();
        assert!(query.sql.starts_with("SELECT TOP 37 * FROM ("));
        assert!(query.sql.contains("sys.extended_properties"));
        assert!(query.sql.contains("minor_id = 0"));
    }

    #[test]
    fn structure_search_reserves_a_separate_budget_for_table_comments() {
        // Column hits use the full limit and table-comment hits get an extra reservation; the outer cap is their sum,
        // so no number of column hits can push table-comment hits out of the UNION.
        let query = build_database_structure_search_sql(DatabaseStructureSearchSqlOptions {
            database_type: Some(DatabaseType::Mysql),
            driver_profile: None,
            database: "app".to_string(),
            schema: None,
            term: "order".to_string(),
            limit: Some(80),
            classify_dameng_materialized_views: None,
        })
        .unwrap();
        assert!(query.sql.contains("AS field_hits"));
        assert!(query.sql.contains("AS table_hits"));
        // The column branch keeps the full 80
        assert!(query.sql.contains("LIMIT 80 ) AS field_hits"));
        // The table-comment branch reserves 80 / 4 = 20
        assert!(query.sql.contains("LIMIT 20 ) AS table_hits"));
        // Outer cap = 80 + 20, so both branches can fill up without being trimmed
        assert!(query.sql.contains("LIMIT 100"));
    }

    #[test]
    fn tdengine_structure_search_matches_table_comments() {
        // TDengine table comments come from ins_tables (normal tables/subtables) and ins_stables (supertables).
        let query = build_database_structure_search_sql(DatabaseStructureSearchSqlOptions {
            database_type: Some(DatabaseType::Tdengine),
            driver_profile: None,
            database: "pm".to_string(),
            schema: None,
            term: "meter".to_string(),
            limit: Some(40),
            classify_dameng_materialized_views: None,
        })
        .unwrap();
        assert!(query.sql.contains("information_schema.ins_columns"));
        assert!(query.sql.contains("information_schema.ins_tables"));
        assert!(query.sql.contains("information_schema.ins_stables"));
        assert!(query.sql.contains("table_comment IS NOT NULL"));
        assert!(query.sql.contains("db_name = 'pm'"));
        // LIMIT can only attach to parenthesized subqueries: every UNION branch needs its own parentheses (40 and 40/4=10).
        assert_eq!(query.sql.matches("( SELECT").count(), 3);
        assert!(query.sql.contains("LIMIT 40 )"));
        assert!(query.sql.contains("LIMIT 10 )"));
        assert!(query.sql.contains("LIMIT 50"));
        // TDengine has no ESCAPE and no column comments (ins_columns has no note column), so only col_name is matched.
        assert!(!query.sql.contains("ESCAPE"));
        assert!(!query.sql.contains("note"));
        assert!(query.sql.contains("LOWER(col_name) LIKE '%meter%'"));
    }

    #[test]
    fn dameng_materialized_view_classification_is_isolated_from_oracle() {
        for (database_type, profile, is_dameng) in [
            (DatabaseType::Dameng, None, true),
            (DatabaseType::Jdbc, Some("dameng"), true),
            (DatabaseType::Jdbc, Some("dm8"), true),
            (DatabaseType::Oracle, None, false),
            (DatabaseType::OceanbaseOracle, None, false),
            (DatabaseType::Jdbc, Some("oracle"), false),
        ] {
            let sql = build_database_structure_search_sql(DatabaseStructureSearchSqlOptions {
                database_type: Some(database_type),
                driver_profile: profile.map(str::to_string),
                database: "app".to_string(),
                schema: Some("OWNER".to_string()),
                term: "user".to_string(),
                limit: Some(40),
                classify_dameng_materialized_views: None,
            })
            .unwrap()
            .sql;
            assert_eq!(sql.matches("AS object_type").count(), 2);
            assert!(sql.contains("ROWNUM <= 40"));
            assert!(sql.contains("ROWNUM <= 10"));
            assert!(sql.contains("ROWNUM <= 50"));
            assert_eq!(sql.contains("SYS.SYSOBJECTS"), is_dameng);
            assert_eq!(sql.contains("INFO1"), is_dameng);
            if is_dameng {
                assert_eq!(sql.matches("(mv.INFO1 & 0x200) > 0").count(), 2);
                assert_eq!(sql.matches("s.ID = mv.SCHID AND s.TYPE$ = 'SCH'").count(), 2);
                assert_eq!(sql.matches("s.NAME = o.OWNER AND mv.NAME = o.OBJECT_NAME").count(), 2);
                assert_eq!(sql.matches("mv.TYPE$ = 'SCHOBJ'").count(), 2);
                assert_eq!(sql.matches("mv.SUBTYPE$ = 'VIEW'").count(), 2);
                assert!(sql.contains("o.OWNER = c.OWNER AND o.OBJECT_NAME = c.TABLE_NAME"));
                assert!(sql.contains("o.OWNER = t.OWNER AND o.OBJECT_NAME = t.TABLE_NAME"));
            }
        }
    }

    #[test]
    fn dameng_structure_search_can_disable_materialized_view_catalog_access() {
        let query = build_database_structure_search_sql(DatabaseStructureSearchSqlOptions {
            database_type: Some(DatabaseType::Dameng),
            driver_profile: None,
            database: "SYSDBA".to_string(),
            schema: Some("APP".to_string()),
            term: "user".to_string(),
            limit: Some(20),
            classify_dameng_materialized_views: Some(false),
        })
        .unwrap();
        assert!(query.sql.contains("ALL_TAB_COLUMNS"));
        assert!(query.sql.contains("o.OBJECT_TYPE = 'MATERIALIZED VIEW'"));
        assert!(!query.sql.contains("SYS.SYSOBJECTS"));
        assert!(!query.sql.contains("SCHID"));
        assert!(!query.sql.contains("INFO1"));
    }

    #[test]
    fn structure_search_table_comment_sources_per_dialect() {
        // Relational dialects must each provide a table-comment source; a missing one does not break column search.
        let cases = [
            (DatabaseType::Postgres, "pg_description"),
            (DatabaseType::Oracle, "ALL_TAB_COMMENTS"),
            (DatabaseType::Snowflake, "information_schema.tables"),
            (DatabaseType::ClickHouse, "system.tables"),
            (DatabaseType::Tdengine, "information_schema.ins_tables"),
        ];
        for (database_type, expected) in cases {
            let query = build_database_structure_search_sql(DatabaseStructureSearchSqlOptions {
                database_type: Some(database_type),
                driver_profile: None,
                database: "app".to_string(),
                schema: None,
                term: "user".to_string(),
                limit: Some(10),
                classify_dameng_materialized_views: None,
            })
            .unwrap_or_else(|| panic!("expected structure search SQL for {:?}", database_type));
            assert!(
                query.sql.contains(expected),
                "expected {:?} structure search SQL to reference {}",
                database_type,
                expected
            );
        }
    }
}
