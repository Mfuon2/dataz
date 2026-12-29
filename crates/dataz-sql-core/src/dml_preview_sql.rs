//! "Preview changes" SQL generation: rewrites one DML statement from the SQL editor (UPDATE / INSERT / DELETE)
//! into a read-only SELECT, used to dry-run a preview of the affected data before execution.
//!
//! Approach: instead of rebuilding a sqlparser AST by hand, reuse sqlparser's dialect-correct rendering
//! of expressions / tables / WHERE (`Display` round-trip) and only assemble strings at the outer level:
//!   UPDATE t SET a = 123 WHERE id = 1
//!     → SELECT *, 123 AS "a (new)" FROM t WHERE id = 1
//! `SELECT *` expands all current values of affected rows; new-value columns (alias suffix ` (new)`) are appended at the end;
//! SET expressions are carried over as-is (evaluated against the old row they yield the new value, so `SET a = a + 1` works too).
//! MySQL single-table UPDATE assigns left to right, so preview is refused when a later SET expression references a column assigned earlier.
//! Note: SET / VALUES expressions are re-evaluated in the preview SELECT, so expressions with side effects
//! (advancing sequences, volatile functions) take effect in the preview too, and non-deterministic functions may preview different values than the real run.
//!
//! Statements that cannot be rewritten safely return Err (English message, shown by the frontend as a toast; the original statement can still be executed).

use std::ops::ControlFlow;

use sqlparser::ast::{
    visit_expressions, AssignmentTarget, Expr, Ident, ObjectNamePart, SetExpr, Statement, TableWithJoins,
};
use sqlparser::dialect::{
    ClickHouseDialect, DuckDbDialect, GenericDialect, MsSqlDialect, MySqlDialect, PostgreSqlDialect, SQLiteDialect,
    SparkSqlDialect,
};
use sqlparser::parser::Parser;

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DmlChangePreviewSqlOptions {
    /// The DML statement the user wrote (usually the current statement).
    pub sql: String,
    /// Connection type (determines the parse dialect / default identifier quote).
    pub database_type: Option<String>,
    /// The connection's identifier quote character (e.g. `"`, `` ` ``, `[`); falls back to the dialect when None.
    pub identifier_quote: Option<String>,
    /// Target table columns (in ordinal order). When provided for a single-table UPDATE, each new-value column follows its original column.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub columns: Option<Vec<String>>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DmlChangePreviewTableRef {
    pub catalog: Option<String>,
    pub database: Option<String>,
    pub schema: Option<String>,
    pub table: Option<String>,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DmlChangePreviewSqlResult {
    /// The generated read-only SELECT.
    pub sql: String,
    /// Statement kind: update / insert / delete.
    pub operation: String,
    /// Whether there are "new value" columns (UPDATE only; INSERT columns are already the new values).
    pub has_new_value_columns: bool,
    /// The statement's target table reference (lets the frontend fetch column metadata to interleave new-value columns).
    pub tables: Vec<DmlChangePreviewTableRef>,
}

fn normalize_dialect(database_type: Option<&str>) -> &'static str {
    match database_type.unwrap_or("generic").to_ascii_lowercase().as_str() {
        "postgres" | "postgresql" | "redshift" | "opengauss" | "gaussdb" | "highgo" | "uxdb" | "questdb" => "postgres",
        "mysql" | "mariadb" | "doris" | "starrocks" | "manticoresearch" | "oceanbase" | "tidb" => "mysql",
        "sqlite" => "sqlite",
        "sqlserver" | "mssql" => "sqlserver",
        "clickhouse" => "clickhouse",
        "duckdb" => "duckdb",
        "spark" | "sparksql" => "spark",
        _ => "generic",
    }
}

fn parse_statements(sql: &str, dialect_key: &str) -> Result<Vec<Statement>, String> {
    match dialect_key {
        "postgres" => Parser::parse_sql(&PostgreSqlDialect {}, sql),
        "mysql" => Parser::parse_sql(&MySqlDialect {}, sql),
        "sqlite" => Parser::parse_sql(&SQLiteDialect {}, sql),
        "sqlserver" => Parser::parse_sql(&MsSqlDialect {}, sql),
        "clickhouse" => Parser::parse_sql(&ClickHouseDialect {}, sql),
        "duckdb" => Parser::parse_sql(&DuckDbDialect {}, sql),
        "spark" => Parser::parse_sql(&SparkSqlDialect {}, sql),
        _ => Parser::parse_sql(&GenericDialect {}, sql),
    }
    .map_err(|error| format!("Failed to parse the statement: {error}"))
}

fn quote_identifier(name: &str, quote: Option<&str>, dialect_key: &str) -> String {
    if let Some(value) = quote {
        if value == "`" || value == "\"" || value == "'" {
            return format!("{value}{name}{value}");
        }
        if value == "[" {
            return format!("[{name}]");
        }
    }
    match dialect_key {
        "mysql" => format!("`{name}`"),
        _ => format!("\"{name}\""),
    }
}

/// Extracts the column name from an assignment target (`t.a` → `a`).
fn assignment_target_column(target: &AssignmentTarget) -> Option<&Ident> {
    match target {
        AssignmentTarget::ColumnName(object_name) => object_name.0.last().and_then(ObjectNamePart::as_ident),
        AssignmentTarget::Tuple(_) => None,
    }
}

fn unsupported(reason: &str) -> String {
    format!("Preview is not supported: {reason}")
}

/// Whether the expression references one of the given target-table columns (case-insensitive). Both `a` and `t.a` (table name or alias qualified)
/// count; other qualifiers (such as `u.a` in a subquery) do not.
fn expr_references_any_column(expr: &Expr, columns: &[String], table_qualifiers: &[String]) -> bool {
    visit_expressions(expr, |expr| {
        let column = match expr {
            Expr::Identifier(ident) => Some(ident),
            Expr::CompoundIdentifier(parts) if parts.len() >= 2 => {
                let qualifier = parts[parts.len() - 2].value.to_lowercase();
                if table_qualifiers.contains(&qualifier) {
                    parts.last()
                } else {
                    None
                }
            }
            _ => None,
        };
        match column {
            Some(ident) if columns.contains(&ident.value.to_lowercase()) => ControlFlow::Break(()),
            _ => ControlFlow::Continue(()),
        }
    })
    .is_break()
}

/// Qualifiers usable for a single-table UPDATE target (last segment of the table name and the alias, lowercase).
fn update_table_qualifiers(update: &sqlparser::ast::Update) -> Vec<String> {
    let mut qualifiers = Vec::new();
    if let sqlparser::ast::TableFactor::Table { name, alias, .. } = &update.table.relation {
        if let Some(ident) = name.0.last().and_then(ObjectNamePart::as_ident) {
            qualifiers.push(ident.value.to_lowercase());
        }
        if let Some(alias) = alias {
            qualifiers.push(alias.name.value.to_lowercase());
        }
    }
    qualifiers
}

/// UPDATE → SELECT <interleaved columns> FROM … WHERE …
///
/// With a target column list and a single table, columns are interleaved as "col, col (new)" so each new-value column follows
/// its original column; otherwise falls back to `SELECT *, <SET expr> AS "col (new)", …` (appended at the end).
fn build_update_preview(
    update: &sqlparser::ast::Update,
    dialect_key: &str,
    quote: Option<&str>,
    columns: Option<&[String]>,
) -> Result<String, String> {
    // Collect SET new-value expressions: for repeated assignments to a column the last one wins, but first-seen column order is kept.
    #[derive(Clone)]
    struct SetItem {
        column: String,
        expr: String,
    }
    let mut set_items: Vec<SetItem> = Vec::new();
    let mut set_order: Vec<String> = Vec::new(); // lowercase column names, in order
    let single_table = update.table.joins.is_empty() && update.from.is_none();
    let mysql_left_to_right = dialect_key == "mysql" && single_table;
    let table_qualifiers = if mysql_left_to_right { update_table_qualifiers(update) } else { Vec::new() };
    for assignment in &update.assignments {
        let Some(column) = assignment_target_column(&assignment.target) else {
            return Err(unsupported("UPDATE assignment target is not a single column"));
        };
        let column_name = column.value.clone();
        let key = column_name.to_lowercase();
        // MySQL single-table UPDATE assigns left to right: in `SET a = a + 1, b = a`, b gets the new a,
        // so a preview evaluated against the old row would show wrong values; statements referencing earlier-assigned columns are refused.
        if mysql_left_to_right && expr_references_any_column(&assignment.value, &set_order, &table_qualifiers) {
            return Err(unsupported("MySQL applies SET assignments left to right"));
        }
        if let Some(position) = set_order.iter().position(|existing| *existing == key) {
            set_order.remove(position);
            set_items.remove(position);
        }
        set_order.push(key);
        set_items.push(SetItem { column: column_name, expr: assignment.value.to_string() });
    }

    // Postgres `UPDATE … FROM …`: one target row may match several source rows; the real UPDATE updates it once,
    // but the rewritten SELECT would show the row several times (join fan-out), so preview is refused.
    if let Some(from_kind) = &update.from {
        let extra_count = match from_kind {
            sqlparser::ast::UpdateTableFromKind::BeforeSet(list)
            | sqlparser::ast::UpdateTableFromKind::AfterSet(list) => list.len(),
        };
        if extra_count > 0 {
            return Err(unsupported("UPDATE ... FROM"));
        }
    }
    let from_sql = update.table.to_string();

    let render_new_value = |item: &SetItem| -> String {
        format!("{} AS {}", item.expr, quote_identifier(&format!("{} (new)", item.column), quote, dialect_key))
    };
    let append_items: Vec<String> = set_items.iter().map(render_new_value).collect();

    // Single table + column list provided → interleave (each new-value column follows its original column).
    let select_items = if single_table {
        match columns {
            Some(column_list) if !column_list.is_empty() => {
                let mut projection: Vec<String> = Vec::new();
                let mut placed: Vec<String> = Vec::new();
                for column in column_list {
                    projection.push(quote_identifier(column, quote, dialect_key));
                    let key = column.to_lowercase();
                    if let Some(position) = set_order.iter().position(|existing| *existing == key) {
                        projection.push(render_new_value(&set_items[position]));
                        placed.push(key);
                    }
                }
                // SET columns missing from the column list (case differences / virtual columns, etc.) are appended at the end so none are lost.
                for (index, key) in set_order.iter().enumerate() {
                    if !placed.contains(key) {
                        projection.push(render_new_value(&set_items[index]));
                    }
                }
                projection.join(", ")
            }
            _ => {
                if append_items.is_empty() {
                    "*".to_string()
                } else {
                    format!("*, {}", append_items.join(", "))
                }
            }
        }
    } else if append_items.is_empty() {
        "*".to_string()
    } else {
        format!("*, {}", append_items.join(", "))
    };

    let mut sql = format!("SELECT {select_items} FROM {from_sql}");
    if let Some(selection) = &update.selection {
        sql.push_str(&format!(" WHERE {selection}"));
    }
    if !update.order_by.is_empty() {
        let order_by = update.order_by.iter().map(|item| item.to_string()).collect::<Vec<_>>().join(", ");
        sql.push_str(&format!(" ORDER BY {order_by}"));
    }
    if let Some(limit) = &update.limit {
        sql.push_str(&format!(" LIMIT {limit}"));
    }
    Ok(sql)
}

/// INSERT … VALUES → SELECT <value row> UNION ALL … (column names come from the insert columns, showing the rows about to be inserted).
fn build_insert_preview(
    insert: &sqlparser::ast::Insert,
    dialect_key: &str,
    quote: Option<&str>,
) -> Result<String, String> {
    // MySQL `INSERT INTO t SET a=1, b=2`
    if !insert.assignments.is_empty() {
        let items: Vec<String> = insert
            .assignments
            .iter()
            .map(|assignment| {
                let col = assignment_target_column(&assignment.target)
                    .ok_or_else(|| unsupported("INSERT ... SET assignment target is not a single column"))?;
                Ok(format!("{} AS {}", assignment.value, quote_identifier(&col.value, quote, dialect_key)))
            })
            .collect::<Result<Vec<_>, String>>()?;
        if items.is_empty() {
            return Err(unsupported("INSERT ... SET has no assignments"));
        }
        return Ok(format!("SELECT {}", items.join(", ")));
    }

    let Some(source) = &insert.source else {
        return Err(unsupported("INSERT has no source"));
    };

    match source.body.as_ref() {
        SetExpr::Values(values) => {
            let column_names: Vec<String> = insert
                .columns
                .iter()
                .filter_map(|column| {
                    column.0.last().and_then(ObjectNamePart::as_ident).map(|ident| ident.value.clone())
                })
                .collect();
            if !column_names.is_empty() && values.rows.iter().any(|row| row.content.len() != column_names.len()) {
                return Err(unsupported("INSERT VALUES row length does not match the column list"));
            }
            let render_row = |row_exprs: &[Expr]| -> String {
                let cells: Vec<String> = row_exprs
                    .iter()
                    .enumerate()
                    .map(|(index, expr)| {
                        let expr_text = expr.to_string();
                        if column_names.is_empty() {
                            expr_text
                        } else {
                            format!("{expr_text} AS {}", quote_identifier(&column_names[index], quote, dialect_key))
                        }
                    })
                    .collect();
                format!("SELECT {}", cells.join(", "))
            };
            let rows = values.rows.iter().collect::<Vec<_>>();
            let Some(first) = rows.first() else {
                return Err(unsupported("INSERT VALUES is empty"));
            };
            let mut sql = render_row(&first.content);
            for row in rows.iter().skip(1) {
                sql.push_str(" UNION ALL ");
                sql.push_str(&render_row(&row.content));
            }
            Ok(sql)
        }
        _ => {
            // INSERT … SELECT: the preview is the source query (the rows that would be inserted).
            Ok(source.to_string())
        }
    }
}

/// DELETE → SELECT * FROM … WHERE … (shows the rows to be deleted; no "new value" columns).
fn build_delete_preview(
    delete: &sqlparser::ast::Delete,
    _dialect_key: &str,
    _quote: Option<&str>,
) -> Result<String, String> {
    let from_sql = match &delete.from {
        sqlparser::ast::FromTable::WithFromKeyword(tables) | sqlparser::ast::FromTable::WithoutKeyword(tables) => {
            tables.iter().map(|table: &TableWithJoins| table.to_string()).collect::<Vec<_>>().join(", ")
        }
    };
    if from_sql.is_empty() {
        return Err(unsupported("DELETE has no FROM"));
    }
    let mut sql = format!("SELECT * FROM {from_sql}");
    if let Some(using) = &delete.using {
        if !using.is_empty() {
            let using_sql = using.iter().map(|table| table.to_string()).collect::<Vec<_>>().join(", ");
            sql.push_str(&format!(", {using_sql}"));
        }
    }
    if let Some(selection) = &delete.selection {
        sql.push_str(&format!(" WHERE {selection}"));
    }
    if !delete.order_by.is_empty() {
        let order_by = delete.order_by.iter().map(|item| item.to_string()).collect::<Vec<_>>().join(", ");
        sql.push_str(&format!(" ORDER BY {order_by}"));
    }
    if let Some(limit) = &delete.limit {
        sql.push_str(&format!(" LIMIT {limit}"));
    }
    Ok(sql)
}

pub fn build_dml_change_preview_sql(options: DmlChangePreviewSqlOptions) -> Result<DmlChangePreviewSqlResult, String> {
    let dialect_key = normalize_dialect(options.database_type.as_deref());
    let statements = parse_statements(&options.sql, dialect_key)?;
    let statement = match statements.len() {
        0 => return Err(unsupported("no statement to preview")),
        1 => &statements[0],
        _ => return Err(unsupported("only one statement can be previewed at a time")),
    };
    let quote = options.identifier_quote.as_deref();
    let columns = options.columns.as_deref();
    match statement {
        Statement::Update(update) => Ok(DmlChangePreviewSqlResult {
            sql: build_update_preview(update, dialect_key, quote, columns)?,
            operation: "update".to_string(),
            has_new_value_columns: true,
            tables: vec![update_primary_table_ref(update)],
        }),
        Statement::Insert(insert) => Ok(DmlChangePreviewSqlResult {
            sql: build_insert_preview(insert, dialect_key, quote)?,
            operation: "insert".to_string(),
            has_new_value_columns: true,
            tables: vec![insert_table_ref(insert)],
        }),
        Statement::Delete(delete) => Ok(DmlChangePreviewSqlResult {
            sql: build_delete_preview(delete, dialect_key, quote)?,
            operation: "delete".to_string(),
            has_new_value_columns: false,
            tables: vec![delete_table_ref(delete)],
        }),
        _ => Err(unsupported("only UPDATE / INSERT / DELETE statements can be previewed")),
    }
}

fn object_name_table_ref(name: &sqlparser::ast::ObjectName) -> DmlChangePreviewTableRef {
    let names: Vec<String> =
        name.0.iter().filter_map(|part| part.as_ident().map(|ident| ident.value.clone())).collect();
    match names.len() {
        4 => DmlChangePreviewTableRef {
            catalog: Some(names[0].clone()),
            database: Some(names[1].clone()),
            schema: Some(names[2].clone()),
            table: Some(names[3].clone()),
        },
        3 => DmlChangePreviewTableRef {
            catalog: None,
            database: Some(names[0].clone()),
            schema: Some(names[1].clone()),
            table: Some(names[2].clone()),
        },
        2 => DmlChangePreviewTableRef {
            catalog: None,
            database: None,
            schema: Some(names[0].clone()),
            table: Some(names[1].clone()),
        },
        1 => DmlChangePreviewTableRef { catalog: None, database: None, schema: None, table: names.into_iter().next() },
        _ => DmlChangePreviewTableRef { catalog: None, database: None, schema: None, table: None },
    }
}

fn update_primary_table_ref(update: &sqlparser::ast::Update) -> DmlChangePreviewTableRef {
    match &update.table.relation {
        sqlparser::ast::TableFactor::Table { name, .. } => object_name_table_ref(name),
        _ => DmlChangePreviewTableRef { catalog: None, database: None, schema: None, table: None },
    }
}

fn insert_table_ref(insert: &sqlparser::ast::Insert) -> DmlChangePreviewTableRef {
    match &insert.table {
        sqlparser::ast::TableObject::TableName(name) => object_name_table_ref(name),
        _ => DmlChangePreviewTableRef { catalog: None, database: None, schema: None, table: None },
    }
}

fn delete_table_ref(delete: &sqlparser::ast::Delete) -> DmlChangePreviewTableRef {
    if let Some(first) = delete.tables.first() {
        return object_name_table_ref(first);
    }
    let tables = match &delete.from {
        sqlparser::ast::FromTable::WithFromKeyword(tables) | sqlparser::ast::FromTable::WithoutKeyword(tables) => {
            tables
        }
    };
    match tables.first().and_then(|table| match &table.relation {
        sqlparser::ast::TableFactor::Table { name, .. } => Some(name),
        _ => None,
    }) {
        Some(name) => object_name_table_ref(name),
        None => DmlChangePreviewTableRef { catalog: None, database: None, schema: None, table: None },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn preview(sql: &str, database_type: &str) -> Result<DmlChangePreviewSqlResult, String> {
        build_dml_change_preview_sql(DmlChangePreviewSqlOptions {
            sql: sql.to_string(),
            database_type: Some(database_type.to_string()),
            identifier_quote: None,
            columns: None,
        })
    }

    fn preview_with_columns(
        sql: &str,
        database_type: &str,
        columns: Vec<String>,
    ) -> Result<DmlChangePreviewSqlResult, String> {
        build_dml_change_preview_sql(DmlChangePreviewSqlOptions {
            sql: sql.to_string(),
            database_type: Some(database_type.to_string()),
            identifier_quote: None,
            columns: Some(columns),
        })
    }

    #[test]
    fn update_simple_single_table() {
        let result = preview("UPDATE admin_sessions SET public_id = 123 WHERE id = 1", "mysql").unwrap();
        assert_eq!(result.operation, "update");
        assert_eq!(result.sql, "SELECT *, 123 AS `public_id (new)` FROM admin_sessions WHERE id = 1");
    }

    #[test]
    fn update_multiple_assignments_and_expression() {
        let result = preview("UPDATE t SET a = 1, b = a + 1", "postgres").unwrap();
        assert_eq!(result.sql, "SELECT *, 1 AS \"a (new)\", a + 1 AS \"b (new)\" FROM t");
    }

    #[test]
    fn update_deduplicates_same_column_last_wins() {
        let result = preview("UPDATE t SET x = 1, x = 2", "postgres").unwrap();
        assert_eq!(result.sql, "SELECT *, 2 AS \"x (new)\" FROM t");
    }

    #[test]
    fn update_mysql_rejects_set_that_reads_an_earlier_assignment() {
        // MySQL single-table UPDATE assigns left to right, so `b = a` sees the new `a`
        // and `a = a + 1, a = a + 1` adds 2; a SELECT over the old row cannot show that.
        for (sql, database_type) in [
            ("UPDATE t SET a = a + 1, b = a WHERE id = 1", "mysql"),
            ("UPDATE t SET a = a + 1, a = a + 1 WHERE id = 1", "mysql"),
            ("UPDATE t SET A = 1, b = t.a + 1", "mariadb"),
            ("UPDATE t SET a = 1, b = COALESCE(`a`, 0)", "mysql"),
            ("UPDATE db.t AS x SET a = 1, b = x.a", "mysql"),
        ] {
            let error = preview(sql, database_type).unwrap_err();
            assert_eq!(error, "Preview is not supported: MySQL applies SET assignments left to right", "{sql}");
        }
    }

    #[test]
    fn update_mysql_keeps_preview_when_set_items_are_independent() {
        let result = preview("UPDATE t SET a = 1, b = c + 1, a = 2 WHERE id = 1", "mysql").unwrap();
        assert_eq!(result.sql, "SELECT *, c + 1 AS `b (new)`, 2 AS `a (new)` FROM t WHERE id = 1");
        let result = preview("UPDATE t SET a = a + 1, b = b * 2 WHERE id = 1", "mysql").unwrap();
        assert_eq!(result.sql, "SELECT *, a + 1 AS `a (new)`, b * 2 AS `b (new)` FROM t WHERE id = 1");
        // Columns of other tables (here a subquery's `u.a`) are not the earlier assignment.
        let result = preview("UPDATE t SET a = 1, b = (SELECT max(u.a) FROM u)", "mysql").unwrap();
        assert_eq!(result.sql, "SELECT *, 1 AS `a (new)`, (SELECT max(u.a) FROM u) AS `b (new)` FROM t");
        // PostgreSQL evaluates every SET expression against the old row.
        let result = preview("UPDATE t SET a = a + 1, b = a WHERE id = 1", "postgres").unwrap();
        assert_eq!(result.sql, "SELECT *, a + 1 AS \"a (new)\", a AS \"b (new)\" FROM t WHERE id = 1");
    }

    #[test]
    fn update_with_alias_and_join() {
        let result = preview("UPDATE a JOIN b ON a.id = b.id SET a.x = b.x WHERE a.id = 1", "mysql").unwrap();
        assert_eq!(result.sql, "SELECT *, b.x AS `x (new)` FROM a JOIN b ON a.id = b.id WHERE a.id = 1");
    }

    #[test]
    fn update_postgres_from_clause_rejected() {
        // A target row of `UPDATE … FROM …` may match several source rows; the join rewrite would double count, so preview must be refused.
        let error = preview("UPDATE t SET x = s.y FROM s WHERE t.id = s.id", "postgres").unwrap_err();
        assert_eq!(error, "Preview is not supported: UPDATE ... FROM");
    }

    #[test]
    fn update_where_missing() {
        let result = preview("UPDATE t SET x = 1", "sqlite").unwrap();
        assert_eq!(result.sql, "SELECT *, 1 AS \"x (new)\" FROM t");
    }

    #[test]
    fn insert_values_with_columns() {
        let result = preview("INSERT INTO t (a, b) VALUES (1, 'x'), (2, 'y')", "postgres").unwrap();
        assert_eq!(result.sql, "SELECT 1 AS \"a\", 'x' AS \"b\" UNION ALL SELECT 2 AS \"a\", 'y' AS \"b\"");
    }

    #[test]
    fn insert_select_source() {
        let result = preview("INSERT INTO t SELECT id, name FROM src WHERE active", "postgres").unwrap();
        assert_eq!(result.sql, "SELECT id, name FROM src WHERE active");
    }

    #[test]
    fn insert_set_mysql() {
        let result = preview("INSERT INTO t SET a = 1, b = 'x'", "mysql").unwrap();
        assert_eq!(result.sql, "SELECT 1 AS `a`, 'x' AS `b`");
    }

    #[test]
    fn delete_simple() {
        let result = preview("DELETE FROM t WHERE id = 1", "postgres").unwrap();
        assert_eq!(result.operation, "delete");
        assert_eq!(result.sql, "SELECT * FROM t WHERE id = 1");
    }

    #[test]
    fn delete_mysql_multi_table() {
        let result = preview("DELETE d FROM d JOIN logs l ON d.id = l.id WHERE l.ts < '2020-01-01'", "mysql").unwrap();
        assert_eq!(result.sql, "SELECT * FROM d JOIN logs l ON d.id = l.id WHERE l.ts < '2020-01-01'");
    }

    #[test]
    fn rejects_multiple_statements() {
        assert!(preview("UPDATE t SET a = 1; UPDATE t2 SET b = 2", "postgres").is_err());
    }

    #[test]
    fn rejects_non_dml() {
        assert!(preview("SELECT * FROM t", "postgres").is_err());
    }

    #[test]
    fn respects_identifier_quote() {
        let result = build_dml_change_preview_sql(DmlChangePreviewSqlOptions {
            sql: "UPDATE t SET a = 1 WHERE id = 1".to_string(),
            database_type: Some("postgres".to_string()),
            identifier_quote: Some("\"".to_string()),
            columns: None,
        })
        .unwrap();
        assert_eq!(result.sql, "SELECT *, 1 AS \"a (new)\" FROM t WHERE id = 1");
    }

    #[test]
    fn update_sqlserver_bracket_quote() {
        let result = build_dml_change_preview_sql(DmlChangePreviewSqlOptions {
            sql: "UPDATE dbo.t SET a = 1 WHERE id = 1".to_string(),
            database_type: Some("sqlserver".to_string()),
            identifier_quote: Some("[".to_string()),
            columns: None,
        })
        .unwrap();
        assert_eq!(result.sql, "SELECT *, 1 AS [a (new)] FROM dbo.t WHERE id = 1");
    }

    #[test]
    fn update_interleaves_new_value_after_its_original_column() {
        let result = preview_with_columns(
            "UPDATE admin_sessions SET public_id = 123 WHERE id = 1",
            "mysql",
            vec!["id".to_string(), "public_id".to_string(), "session".to_string()],
        )
        .unwrap();
        assert_eq!(
            result.sql,
            "SELECT `id`, `public_id`, 123 AS `public_id (new)`, `session` FROM admin_sessions WHERE id = 1"
        );
        assert_eq!(result.tables.len(), 1);
        assert_eq!(result.tables[0].table.as_deref(), Some("admin_sessions"));
    }

    #[test]
    fn update_interleave_multiple_assignments_keeps_order() {
        let result = preview_with_columns(
            "UPDATE t SET b = 2, a = 1",
            "postgres",
            vec!["a".to_string(), "b".to_string(), "c".to_string()],
        )
        .unwrap();
        assert_eq!(result.sql, "SELECT \"a\", 1 AS \"a (new)\", \"b\", 2 AS \"b (new)\", \"c\" FROM t");
    }

    #[test]
    fn update_interleave_missing_set_column_appends_at_end() {
        let result =
            preview_with_columns("UPDATE t SET z = 9", "postgres", vec!["a".to_string(), "b".to_string()]).unwrap();
        assert_eq!(result.sql, "SELECT \"a\", \"b\", 9 AS \"z (new)\" FROM t");
    }

    #[test]
    fn update_multi_table_ignores_columns_for_append_mode() {
        let result = preview_with_columns(
            "UPDATE a JOIN b ON a.id = b.id SET a.x = b.x WHERE a.id = 1",
            "mysql",
            vec!["a_x".to_string()],
        )
        .unwrap();
        assert_eq!(result.sql, "SELECT *, b.x AS `x (new)` FROM a JOIN b ON a.id = b.id WHERE a.id = 1");
    }

    #[test]
    fn table_refs_extracted_for_dml() {
        let update = preview("UPDATE db.public.t SET a = 1", "postgres").unwrap();
        assert_eq!(update.tables.len(), 1);
        assert_eq!(update.tables[0].database.as_deref(), Some("db"));
        assert_eq!(update.tables[0].schema.as_deref(), Some("public"));
        assert_eq!(update.tables[0].table.as_deref(), Some("t"));

        let insert = preview("INSERT INTO orders (id) VALUES (1)", "postgres").unwrap();
        assert_eq!(insert.tables[0].table.as_deref(), Some("orders"));

        let delete = preview("DELETE FROM t WHERE id = 1", "postgres").unwrap();
        assert_eq!(delete.tables[0].table.as_deref(), Some("t"));
    }
}
