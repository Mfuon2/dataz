use serde::{Deserialize, Serialize};

use crate::models::connection::DatabaseType;
use crate::sql_dialect::{
    firebird_rows_clause, pagination_strategy, qualified_table_name, PaginationContext, TablePaginationStrategy,
};

use crate::database_search_sql::{build_table_search_conditions, clamp_limit, DatabaseSearchColumn};

/// Multi-table probe query: merges the search conditions of a batch of tables into one UNION ALL statement;
/// each branch returns (index label, hit count) and wraps the same WHERE condition as the single-table query plus
/// the dialect's row limit, so the COUNT means "this table has at most limit hits".
/// Labels use branch indices t0..tN instead of table-name literals, avoiding identifier escaping entirely;
/// included_indices[k] is the input table index for branch k.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseSearchProbeTable {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub schema: Option<String>,
    pub table_name: String,
    #[serde(default)]
    pub columns: Vec<DatabaseSearchColumn>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseSearchProbeSqlOptions {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub database_type: Option<DatabaseType>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub driver_profile: Option<String>,
    #[serde(default)]
    pub tables: Vec<DatabaseSearchProbeTable>,
    pub term: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseSearchProbeSql {
    pub sql: String,
    pub included_indices: Vec<usize>,
}

pub fn build_database_search_probe_sql(options: DatabaseSearchProbeSqlOptions) -> Option<DatabaseSearchProbeSql> {
    let database_type = options.database_type;
    let driver_profile = options.driver_profile.as_deref();
    let limit = clamp_limit(options.limit);

    let mut branches = Vec::new();
    let mut included_indices = Vec::new();
    for (index, table) in options.tables.iter().enumerate() {
        // Tables without searchable columns are dropped from the probe batch without stopping the rest (the caller advances progress by processed count).
        let Some(conditions) =
            build_table_search_conditions(database_type, driver_profile, &table.columns, &options.term)
        else {
            continue;
        };
        let qualified = qualified_table_name(database_type, table.schema.as_deref(), &table.table_name);
        let label = format!("t{}", branches.len());
        branches.push(probe_branch_sql(database_type, &qualified, &conditions.where_clause, &label, limit));
        included_indices.push(index);
    }

    if branches.is_empty() {
        return None;
    }
    Some(DatabaseSearchProbeSql { sql: branches.join("\nUNION ALL\n"), included_indices })
}

fn probe_branch_sql(
    database_type: Option<DatabaseType>,
    qualified_table: &str,
    where_clause: &str,
    label: &str,
    limit: usize,
) -> String {
    let limited_inner = match pagination_strategy(database_type, PaginationContext::BoundedRead) {
        // Teradata spells the row cap as `TOP n` and rejects `LIMIT` (#14604). The
        // probe never pages, so `TOP` expresses the limit exactly.
        _ if database_type == Some(DatabaseType::Teradata) => {
            format!("SELECT TOP {limit} 1 FROM {qualified_table} WHERE ({where_clause})")
        }
        // Totality arm: the guard above already handled Teradata.
        TablePaginationStrategy::SqlServerTop
        | TablePaginationStrategy::IrisTop
        | TablePaginationStrategy::TeradataTop => {
            format!("SELECT TOP {limit} 1 FROM {qualified_table} WHERE ({where_clause})")
        }
        TablePaginationStrategy::InformixFirst => {
            format!("SELECT FIRST {limit} 1 FROM {qualified_table} WHERE ({where_clause})")
        }
        TablePaginationStrategy::FirebirdRows => {
            format!("SELECT 1 FROM {qualified_table} WHERE ({where_clause}) {}", firebird_rows_clause(limit, 0))
        }
        TablePaginationStrategy::Db2FetchFirst | TablePaginationStrategy::FetchFirst => {
            format!("SELECT 1 FROM {qualified_table} WHERE ({where_clause}) FETCH FIRST {limit} ROWS ONLY")
        }
        TablePaginationStrategy::Rownum => {
            format!("SELECT 1 FROM {qualified_table} WHERE ({where_clause}) AND ROWNUM <= {limit}")
        }
        // These strategies have no server-side limit, so COUNT counts every matching row — still correct; the caller's batching bounds the cost.
        // OffsetLimit (Trino/PrestoDB, #16800) is likewise bounded only by `LIMIT`; probes never use OFFSET.
        TablePaginationStrategy::AgentMaxRows
        | TablePaginationStrategy::QuestDbLimit
        | TablePaginationStrategy::LimitOffset
        | TablePaginationStrategy::OffsetLimit
        | TablePaginationStrategy::Unbounded => {
            format!("SELECT 1 FROM {qualified_table} WHERE ({where_clause}) LIMIT {limit}")
        }
    };
    format!("SELECT '{label}' AS table_label, COUNT(*) AS hits FROM ({limited_inner}) probe_branch")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database_search_sql::build_database_search_sql;

    fn col(name: &str, data_type: &str, is_primary_key: bool) -> DatabaseSearchColumn {
        DatabaseSearchColumn { name: name.to_string(), data_type: data_type.to_string(), is_primary_key }
    }

    fn probe_table(schema: Option<&str>, table: &str, columns: Vec<DatabaseSearchColumn>) -> DatabaseSearchProbeTable {
        DatabaseSearchProbeTable { schema: schema.map(str::to_string), table_name: table.to_string(), columns }
    }

    fn probe_options(
        database_type: DatabaseType,
        tables: Vec<DatabaseSearchProbeTable>,
    ) -> DatabaseSearchProbeSqlOptions {
        DatabaseSearchProbeSqlOptions {
            database_type: Some(database_type),
            driver_profile: None,
            tables,
            term: "alice".to_string(),
            limit: Some(20),
        }
    }

    #[test]
    fn oracle_family_branch_uses_rownum_limited_subquery() {
        let probe = build_database_search_probe_sql(probe_options(
            DatabaseType::Dameng,
            vec![probe_table(Some("DLWEB"), "USERS", vec![col("NAME", "varchar2", false), col("PIC", "blob", false)])],
        ))
        .unwrap();

        assert_eq!(probe.included_indices, vec![0]);
        assert_eq!(
            probe.sql,
            "SELECT 't0' AS table_label, COUNT(*) AS hits FROM \
             (SELECT 1 FROM \"DLWEB\".\"USERS\" WHERE (LOWER(CAST(\"NAME\" AS TEXT)) LIKE '%alice%' ESCAPE '~') AND ROWNUM <= 20) probe_branch"
        );
    }

    #[test]
    fn mysql_family_branch_uses_limit_subquery() {
        let probe = build_database_search_probe_sql(probe_options(
            DatabaseType::Mysql,
            vec![
                probe_table(None, "users", vec![col("email", "varchar", false)]),
                probe_table(None, "orders", vec![col("note", "text", false)]),
            ],
        ))
        .unwrap();

        assert_eq!(probe.included_indices, vec![0, 1]);
        assert!(probe.sql.contains("FROM `users` WHERE"));
        assert!(probe.sql.contains("LIMIT 20"));
        assert_eq!(probe.sql.matches("UNION ALL").count(), 1);
        assert!(probe.sql.contains("'t0' AS table_label"));
        assert!(probe.sql.contains("'t1' AS table_label"));
    }

    /// #14604: Teradata rejects `LIMIT`; the bounded probe caps with `TOP n`.
    #[test]
    fn teradata_branch_uses_top_instead_of_limit() {
        let probe = build_database_search_probe_sql(probe_options(
            DatabaseType::Teradata,
            vec![probe_table(Some("DLWEB"), "USERS", vec![col("NAME", "varchar", false)])],
        ))
        .unwrap();

        assert!(probe.sql.contains("SELECT TOP 20 1 FROM"), "{}", probe.sql);
        assert!(!probe.sql.to_uppercase().contains("LIMIT"), "{}", probe.sql);
    }

    #[test]
    fn sqlserver_branch_uses_top_subquery() {
        let probe = build_database_search_probe_sql(probe_options(
            DatabaseType::SqlServer,
            vec![probe_table(Some("dbo"), "users", vec![col("name", "nvarchar", false)])],
        ))
        .unwrap();
        assert!(probe.sql.contains("SELECT TOP 20 1 FROM [dbo].[users]"));
    }

    #[test]
    fn postgres_branch_uses_limit_subquery() {
        let probe = build_database_search_probe_sql(probe_options(
            DatabaseType::Postgres,
            vec![probe_table(Some("public"), "orders", vec![col("note", "text", false)])],
        ))
        .unwrap();
        assert!(probe.sql.contains("FROM \"public\".\"orders\""));
        assert!(probe.sql.contains("LIMIT 20) probe_branch"));
    }

    #[test]
    fn tables_without_searchable_columns_are_excluded_and_indices_preserved() {
        let probe = build_database_search_probe_sql(probe_options(
            DatabaseType::Mysql,
            vec![
                probe_table(None, "files", vec![col("payload", "blob", false)]),
                probe_table(None, "users", vec![col("email", "varchar", false)]),
                probe_table(None, "empty", vec![]),
            ],
        ))
        .unwrap();

        // Tables without searchable columns are dropped; included_indices points at the original input indices
        assert_eq!(probe.included_indices, vec![1]);
        assert!(probe.sql.contains("'t0' AS table_label"));
        assert!(probe.sql.contains("FROM `users`"));
        assert!(!probe.sql.contains("`files`"));
        assert!(!probe.sql.contains("`empty`"));
    }

    #[test]
    fn empty_or_all_excluded_input_returns_none() {
        assert_eq!(
            build_database_search_probe_sql(DatabaseSearchProbeSqlOptions {
                database_type: Some(DatabaseType::Mysql),
                driver_profile: None,
                tables: vec![],
                term: "alice".to_string(),
                limit: Some(20),
            }),
            None
        );
        assert_eq!(
            build_database_search_probe_sql(probe_options(
                DatabaseType::Mysql,
                vec![probe_table(None, "files", vec![col("payload", "blob", false)])],
            )),
            None
        );
    }

    #[test]
    fn probe_branch_conditions_match_single_table_query_exactly() {
        let columns = vec![col("email", "varchar", false), col("id", "bigint", true)];

        let single = build_database_search_sql(crate::database_search_sql::DatabaseSearchSqlOptions {
            database_type: Some(DatabaseType::Dameng),
            driver_profile: None,
            schema: Some("DLWEB".to_string()),
            table_name: "USERS".to_string(),
            columns: columns.clone(),
            term: "alice".to_string(),
            limit: Some(20),
        })
        .unwrap();
        let probe = build_database_search_probe_sql(probe_options(
            DatabaseType::Dameng,
            vec![probe_table(Some("DLWEB"), "USERS", columns)],
        ))
        .unwrap();

        // The WHERE condition inside a probe branch is identical to the single-table query (numeric-term cases are guaranteed by the shared builder)
        let single_conds = single.sql.split(" WHERE (").nth(1).unwrap().split(")) WHERE ROWNUM").next().unwrap();
        assert!(probe.sql.contains(&format!("WHERE ({single_conds}) AND ROWNUM <= 20) probe_branch")));
    }

    #[test]
    fn numeric_term_adds_equality_predicates_in_probe_branches() {
        let probe = build_database_search_probe_sql(DatabaseSearchProbeSqlOptions {
            database_type: Some(DatabaseType::Mysql),
            driver_profile: None,
            tables: vec![probe_table(None, "orders", vec![col("id", "bigint", true), col("note", "text", false)])],
            term: "42".to_string(),
            limit: Some(20),
        })
        .unwrap();
        assert!(probe.sql.contains("`note`"));
        assert!(probe.sql.contains("`id` = 42"));
    }
}
