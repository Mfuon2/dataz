use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex as StdMutex};
use std::time::{Duration, Instant};

use anyhow::{anyhow, bail, Context, Result};
use chrono::FixedOffset;
use chrono_tz::Tz;
use futures::future::poll_fn;
use serde_json::Value;
use taos::{AsyncFetchable, AsyncQueryable, AsyncTBuilder, RawBlock, ResultSet, Taos, TaosBuilder};
use tokio::time::timeout;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::config::build_dsn;
use crate::model::{
    AgentConnectionInfo, ColumnInfo, CompletionAssistantCandidate, CompletionAssistantRequest,
    CompletionAssistantResponse, ConnectParams, DatabaseConnectionInfo, DatabaseInfo, MetadataListConstraints,
    ObjectInfo, ObjectSource, QueryOptions, QueryPageResult, QueryResult, TableInfo, DEFAULT_MAX_ROWS,
    TDENGINE_DATA_TYPES,
};
use crate::value::{borrowed_value_to_json, TimestampZone};

/// Fallback lifetime of the table-list snapshot.
///
/// SQL run in this process that may change metadata invalidates the snapshot immediately; this only covers
/// metadata changes made by other clients or instances: new tables show up within a minute at most.
/// Scanning a large database is expensive, so it must not be rescanned on every page.
const TABLE_CACHE_TTL: Duration = Duration::from_secs(60);

/// Process-wide table snapshot cache.
///
/// Core's sidebar paging opens a new ephemeral metadata session per request (random session id,
/// closed when the request ends; see `EphemeralAgentMetadataSession` in `crates/dataz-core/src/schema/mod.rs`),
/// and the driver is created and dropped with that session, so a per-instance cache never hits across requests.
/// The snapshot therefore lives at process level, keyed by connection fingerprint + database; the fingerprint
/// keeps connections that share one agent process from seeing each other's data.
static TABLE_SNAPSHOTS: LazyLock<StdMutex<HashMap<String, TableSnapshot>>> = LazyLock::new(Default::default);

/// Metadata generation.
///
/// Incremented after any session runs CREATE/DROP/ALTER and similar statements, so snapshots cached by other
/// sessions expire at once instead of a table created in the SQL editor appearing in the sidebar only after the TTL.
static METADATA_GENERATION: AtomicU64 = AtomicU64::new(0);

const QUERY_SESSION_IDLE_TIMEOUT: Duration = Duration::from_secs(10 * 60);
const DEFAULT_CONNECT_TIMEOUT: Duration = Duration::from_secs(15);

pub struct TdengineDriver {
    connection: Option<Taos>,
    params: ConnectParams,
    server_version: Option<String>,
    session_timezone: Option<TimestampZone>,
    current_database: String,
    query_sessions: HashMap<String, QueryCursor>,
}

struct TableSnapshot {
    loaded_at: Instant,
    /// `METADATA_GENERATION` when the snapshot was built; a different current value means it is stale.
    generation: u64,
    /// Shared by all page requests; a cache hit only bumps the reference count instead of copying the list.
    tables: Arc<Vec<TableInfo>>,
}

struct QueryCursor {
    result_set: ResultSet,
    timezone: Option<TimestampZone>,
    session_timezone: Option<TimestampZone>,
    columns: Vec<String>,
    column_types: Vec<String>,
    affected_rows: i64,
    max_rows: usize,
    rows_read: usize,
    pending_block: Option<RawBlock>,
    pending_row_index: usize,
    pending_row: Option<Vec<Value>>,
    last_accessed_at: Instant,
}

pub fn ensure_crypto_provider() {
    let _ = rustls::crypto::ring::default_provider().install_default();
}

impl TdengineDriver {
    pub fn new() -> Self {
        Self {
            connection: None,
            params: ConnectParams::default(),
            server_version: None,
            session_timezone: None,
            current_database: String::new(),
            query_sessions: HashMap::new(),
        }
    }

    pub async fn connect(&mut self, params: ConnectParams) -> Result<()> {
        ensure_crypto_provider();
        self.disconnect().await;
        let dsn = build_dsn(&params)?;
        let builder =
            TaosBuilder::from_dsn(&dsn.value).with_context(|| "failed to configure TDengine WebSocket connector")?;
        let connect_timeout = connect_timeout(&params);
        let connection = timeout(connect_timeout, builder.build())
            .await
            .map_err(|_| anyhow!("TDengine connection timed out after {} seconds", connect_timeout.as_secs()))??;
        let token = CancellationToken::new();
        let server_version = query_scalar_string(&connection, "SELECT server_version()", &token, 5).await.ok();
        let session_timezone = query_scalar_string(&connection, "SELECT timezone()", &token, 5)
            .await
            .ok()
            .and_then(|value| parse_server_time_zone(&value));
        self.current_database = dsn.database;
        self.server_version = server_version;
        self.session_timezone = session_timezone;
        self.params = params;
        self.connection = Some(connection);
        Ok(())
    }

    pub async fn test_connection(params: ConnectParams) -> Result<DatabaseConnectionInfo> {
        let mut driver = Self::new();
        driver.connect(params).await?;
        let token = CancellationToken::new();
        driver.validate_connection(&token).await?;
        driver.connection_info()?.database_info.ok_or_else(|| anyhow!("TDengine connection metadata is unavailable"))
    }

    pub async fn disconnect(&mut self) {
        self.query_sessions.clear();
        self.server_version = None;
        self.session_timezone = None;
        self.current_database.clear();
        self.connection = None;
    }

    pub async fn validate_connection(&self, token: &CancellationToken) -> Result<()> {
        query_scalar_string(self.require_connection()?, "SELECT server_version()", token, 3).await?;
        Ok(())
    }

    pub fn connection_info(&self) -> Result<AgentConnectionInfo> {
        self.require_connection()?;
        Ok(AgentConnectionInfo {
            identifier_quote: "`".into(),
            compatibility_mode: None,
            database_info: Some(DatabaseConnectionInfo {
                product_name: Some("TDengine".into()),
                product_version: self.server_version.clone(),
                current_database: non_empty(&self.current_database),
                driver_name: Some("taos-connector-rust".into()),
                driver_version: Some("0.12.4-git-f49c3718".into()),
                unquoted_identifier_case: Some("lower"),
                quoted_identifier_case: Some("lower"),
            }),
        })
    }

    pub async fn list_databases(&self, token: &CancellationToken) -> Result<Vec<DatabaseInfo>> {
        let rows = self.query_rows("SHOW DATABASES", token, 0).await?;
        Ok(rows
            .into_iter()
            .filter_map(|row| row.first().and_then(json_text).map(str::to_string))
            .filter(|name| !is_system_database(name))
            .map(|name| DatabaseInfo { name })
            .collect())
    }

    pub fn list_schemas(&self) -> Vec<String> {
        Vec::new()
    }

    pub fn list_data_types(&self) -> Vec<String> {
        TDENGINE_DATA_TYPES.iter().map(|value| (*value).to_string()).collect()
    }

    pub async fn list_tables(
        &mut self,
        database: &str,
        constraints: MetadataListConstraints,
        token: &CancellationToken,
    ) -> Result<Vec<TableInfo>> {
        if !table_type_allowed(&constraints.object_types, "TABLE") {
            return Ok(Vec::new());
        }
        let database = effective_database(database, &self.current_database)?.to_string();
        if let Some(parent) = constraints.parent_name.as_deref().map(str::trim).filter(|value| !value.is_empty()) {
            return self.list_child_tables(&database, parent, &constraints, token).await;
        }
        // Without a search term the sidebar only needs root tables: reading every child table of a large super table is slow and memory-hungry.
        // With a search term use the full snapshot, so child table names are searchable too.
        if constraints.page_table_roots && constraints.filter.trim().is_empty() {
            let roots = self.root_tables(&database, token).await?;
            return Ok(filter_tables(roots.as_slice(), &constraints));
        }
        // Metadata endpoints return rows in no guaranteed order, so server-side paging lets offset skip rows between requests;
        // always read the full list (process-level snapshot) and sort and slice locally.
        let tables = self.all_tables(&database, token).await?;
        Ok(filter_tables(tables.as_slice(), &constraints))
    }

    /// Reads the child tables of one super table (paged, sorted by child table name).
    ///
    /// On 3.x, `ins_tables` filters by `stable_name` and pages on the server without touching other super tables'
    /// child tables; `ORDER BY table_name` keeps offset paging stable. With a search term fuzzy matching is local,
    /// so all child tables of the super table are read and then sliced. 2.x's `SHOW TABLES` already includes the parent super table, so the snapshot is reused.
    async fn list_child_tables(
        &self,
        database: &str,
        parent: &str,
        constraints: &MetadataListConstraints,
        token: &CancellationToken,
    ) -> Result<Vec<TableInfo>> {
        if !uses_information_schema_tables(self.server_version.as_deref()) {
            let tables = self.all_tables(database, token).await?;
            let children: Vec<TableInfo> = tables
                .iter()
                .filter(|table| table.parent_name.as_deref().is_some_and(|name| name.eq_ignore_ascii_case(parent)))
                .cloned()
                .collect();
            return Ok(filter_tables(&children, constraints));
        }
        let server_paged = constraints.filter.trim().is_empty();
        let page = if !server_paged || constraints.limit == 0 {
            String::new()
        } else {
            format!(" LIMIT {} OFFSET {}", constraints.limit, constraints.offset)
        };
        let sql = format!(
            "SELECT table_name FROM information_schema.ins_tables WHERE db_name = {} AND stable_name = {} ORDER BY table_name{}",
            quote_literal(database),
            quote_literal(parent),
            page
        );
        let rows = self.query_rows_with_retry(&sql, token).await?;
        let children: Vec<TableInfo> = tables_from_information_schema_rows(
            rows.into_iter()
                .map(|row| vec![row.into_iter().next().unwrap_or(Value::Null), Value::String(parent.to_string())])
                .collect(),
        );
        if server_paged && constraints.limit != 0 {
            // The offset was already applied on the server; only filter by type/search term locally and don't skip offset again.
            let local = MetadataListConstraints { offset: 0, ..constraints.clone() };
            return Ok(filter_tables(&children, &local));
        }
        Ok(filter_tables(&children, constraints))
    }

    /// Root table snapshot: all super tables plus regular tables that belong to no super table.
    async fn root_tables(&self, database: &str, token: &CancellationToken) -> Result<Arc<Vec<TableInfo>>> {
        if !uses_information_schema_tables(self.server_version.as_deref()) {
            // 2.x has no metadata view filtered by super table, so take root tables from the full snapshot.
            let tables = self.all_tables(database, token).await?;
            let roots: Vec<TableInfo> = tables.iter().filter(|table| table.parent_name.is_none()).cloned().collect();
            return Ok(Arc::new(roots));
        }
        let cache_key = format!("{}|roots", self.table_cache_key(database));
        let generation = METADATA_GENERATION.load(Ordering::Relaxed);
        if let Some(tables) = cached_table_snapshot(&cache_key, generation) {
            return Ok(tables);
        }
        let mut tables = self
            .query_tables(&format!("SHOW {}STABLES", quote_qualified_prefix(database)), "STABLE", false, token)
            .await?;
        let sql = format!(
            "SELECT table_name, stable_name FROM information_schema.ins_tables WHERE db_name = {} AND stable_name IS NULL",
            quote_literal(database)
        );
        let rows = self.query_rows_with_retry(&sql, token).await?;
        tables.extend(tables_from_information_schema_rows(rows));
        let mut seen = HashSet::new();
        tables.retain(|table| seen.insert(format!("{}:{}", table.table_type, table.name)));
        sort_tables_for_hierarchy(&mut tables);
        let tables = Arc::new(tables);
        store_table_snapshot(&cache_key, generation, tables.clone());
        Ok(tables)
    }

    /// Retries a failed metadata query once; cancellation is not retried. If it still fails, the error goes to the caller
    /// so the sidebar shows an error instead of an incomplete list.
    async fn query_rows_with_retry(&self, sql: &str, token: &CancellationToken) -> Result<Vec<Vec<Value>>> {
        let mut last_error = None;
        for _ in 0..2 {
            match self.query_rows(sql, token, 0).await {
                Ok(rows) => return Ok(rows),
                Err(error) if token.is_cancelled() => return Err(error),
                Err(error) => last_error = Some(error),
            }
        }
        Err(last_error.unwrap_or_else(|| anyhow!("TDengine table metadata query failed")))
    }

    pub async fn list_objects(
        &mut self,
        database: &str,
        constraints: MetadataListConstraints,
        token: &CancellationToken,
    ) -> Result<Vec<ObjectInfo>> {
        let database = effective_database(database, &self.current_database)?.to_string();
        let tables = self.list_tables(&database, constraints, token).await?;
        Ok(tables
            .into_iter()
            .map(|table| ObjectInfo {
                name: table.name,
                object_type: table.table_type,
                schema: database.clone(),
                comment: table.comment,
            })
            .collect())
    }

    pub async fn get_columns(&self, database: &str, table: &str, token: &CancellationToken) -> Result<Vec<ColumnInfo>> {
        let database = effective_database(database, &self.current_database)?;
        let rows = self.query_rows(&format!("DESCRIBE {}", qualified_name(database, table)), token, 0).await?;
        Ok(parse_describe_columns(rows))
    }

    pub async fn get_table_comment(&self, _database: &str, _table: &str) -> Result<Option<String>> {
        Ok(None)
    }

    pub async fn get_object_source(
        &self,
        database: &str,
        name: &str,
        object_type: &str,
        token: &CancellationToken,
    ) -> Result<ObjectSource> {
        let database = effective_database(database, &self.current_database)?;
        let mut source = self.get_create_sql(database, name, object_type, token).await?;
        if source.is_empty() {
            let columns = self.get_columns(database, name, token).await?;
            source = build_fallback_table_ddl(database, name, &columns);
        }
        Ok(ObjectSource {
            name: name.to_string(),
            object_type: object_type.to_string(),
            schema: database.to_string(),
            source,
            editable: true,
        })
    }

    pub async fn get_table_ddl(&self, database: &str, table: &str, token: &CancellationToken) -> Result<String> {
        let stable = self.get_create_sql(database, table, "STABLE", token).await?;
        if !stable.is_empty() {
            return Ok(stable);
        }
        let table_source = self.get_create_sql(database, table, "TABLE", token).await?;
        if !table_source.is_empty() {
            return Ok(table_source);
        }
        let columns = self.get_columns(database, table, token).await?;
        Ok(build_fallback_table_ddl(database, table, &columns))
    }

    pub async fn completion_assistant_search(
        &mut self,
        request: CompletionAssistantRequest,
        token: &CancellationToken,
    ) -> Result<CompletionAssistantResponse> {
        let allowed = request.object_kinds.iter().map(|kind| kind.to_ascii_lowercase()).collect::<HashSet<_>>();
        let include_databases = allowed.contains("database") || allowed.contains("schema");
        let include_tables = allowed.is_empty() || allowed.contains("table") || allowed.contains("view");
        let include_columns = allowed.contains("column");
        let max_results = if request.max_results == 0 { 100 } else { request.max_results.min(1000) };
        let mut candidates = Vec::new();
        let requested_database = if !request.parent_schema.trim().is_empty() {
            request.parent_schema.trim()
        } else if !request.schema.trim().is_empty() {
            request.schema.trim()
        } else {
            request.database.trim()
        };
        let databases = if request.global_search || (include_databases && requested_database.is_empty()) {
            self.list_databases(token).await?.into_iter().map(|database| database.name).collect()
        } else {
            vec![effective_database(requested_database, &self.current_database)?.to_string()]
        };

        if include_databases {
            for database in &databases {
                if completion_matches(database, &request) {
                    candidates.push(CompletionAssistantCandidate {
                        name: database.clone(),
                        kind: "schema".into(),
                        database: Some(database.clone()),
                        schema: Some(database.clone()),
                        parent_schema: None,
                        parent_name: None,
                        comment: None,
                        data_type: None,
                    });
                    if candidates.len() >= max_results {
                        return Ok(CompletionAssistantResponse { candidates, incomplete: true, fallback_used: false });
                    }
                }
            }
        }

        for database in databases {
            if include_columns && !request.parent_name.trim().is_empty() {
                for column in self.get_columns(&database, request.parent_name.trim(), token).await? {
                    if completion_matches(&column.name, &request) {
                        candidates.push(CompletionAssistantCandidate {
                            name: column.name,
                            kind: "column".into(),
                            database: Some(database.clone()),
                            schema: Some(database.clone()),
                            parent_schema: Some(database.clone()),
                            parent_name: Some(request.parent_name.trim().to_string()),
                            comment: column.comment,
                            data_type: Some(column.data_type),
                        });
                    }
                    if candidates.len() >= max_results {
                        return Ok(CompletionAssistantResponse { candidates, incomplete: true, fallback_used: false });
                    }
                }
                continue;
            }
            if include_tables {
                let tables = self.all_tables(&database, token).await?;
                for table in tables.iter() {
                    if completion_matches(&table.name, &request) {
                        candidates.push(CompletionAssistantCandidate {
                            name: table.name.clone(),
                            kind: "table".into(),
                            database: Some(database.clone()),
                            schema: Some(database.clone()),
                            parent_schema: None,
                            parent_name: table.parent_name.clone(),
                            comment: table.comment.clone(),
                            data_type: None,
                        });
                    }
                    if candidates.len() >= max_results {
                        return Ok(CompletionAssistantResponse { candidates, incomplete: true, fallback_used: false });
                    }
                }
            }
        }
        Ok(CompletionAssistantResponse { candidates, incomplete: false, fallback_used: false })
    }

    pub async fn execute_query(&mut self, options: QueryOptions, token: &CancellationToken) -> Result<QueryResult> {
        let start = Instant::now();
        self.prepare_database(&options, token).await?;
        let max_rows = normalized_max_rows(options.max_rows);
        let mut cursor = self.start_cursor(&options.sql, max_rows, token, options.timeout_secs).await?;
        let mut page = read_cursor_page(&mut cursor, max_rows, token, options.timeout_secs).await?;
        let (_, truncated) = cursor.prepare_next_page(token, options.timeout_secs).await?;
        page.truncated = truncated;
        if may_change_metadata(&options.sql) {
            invalidate_table_snapshots();
        }
        Ok(QueryResult {
            columns: page.columns,
            column_types: page.column_types,
            rows: page.rows,
            affected_rows: page.affected_rows,
            execution_time_ms: start.elapsed().as_millis() as i64,
            truncated: page.truncated,
        })
    }

    pub async fn execute_query_page(
        &mut self,
        options: QueryOptions,
        token: &CancellationToken,
    ) -> Result<QueryPageResult> {
        let start = Instant::now();
        self.expire_query_sessions();
        self.prepare_database(&options, token).await?;
        let max_rows = normalized_max_rows(options.max_rows);
        let page_size = normalized_page_size(options.page_size, options.fetch_size, max_rows);
        let mut cursor = self.start_cursor(&options.sql, max_rows, token, options.timeout_secs).await?;
        let mut page = read_cursor_page(&mut cursor, page_size, token, options.timeout_secs).await?;
        let (has_more, truncated) = cursor.prepare_next_page(token, options.timeout_secs).await?;
        page.truncated = truncated;
        if has_more {
            let session_id = format!("tdengine-{}", Uuid::new_v4());
            page.session_id = Some(session_id.clone());
            page.has_more = true;
            self.query_sessions.insert(session_id, cursor);
        }
        page.execution_time_ms = start.elapsed().as_millis() as i64;
        if may_change_metadata(&options.sql) {
            invalidate_table_snapshots();
        }
        Ok(page)
    }

    pub async fn fetch_query_page(
        &mut self,
        session_id: &str,
        page_size: usize,
        timeout_secs: u64,
        token: &CancellationToken,
    ) -> Result<QueryPageResult> {
        self.expire_query_sessions();
        let Some(mut cursor) = self.query_sessions.remove(session_id) else {
            bail!("TDengine query session not found: {session_id}");
        };
        cursor.last_accessed_at = Instant::now();
        let page_size = normalized_page_size(page_size, 0, cursor.remaining_limit().max(1));
        let mut page = read_cursor_page(&mut cursor, page_size, token, timeout_secs).await?;
        let (has_more, truncated) = cursor.prepare_next_page(token, timeout_secs).await?;
        page.truncated = truncated;
        if has_more {
            page.session_id = Some(session_id.to_string());
            page.has_more = true;
            self.query_sessions.insert(session_id.to_string(), cursor);
        }
        Ok(page)
    }

    pub fn close_query_session(&mut self, session_id: &str) -> bool {
        self.query_sessions.remove(session_id).is_some()
    }

    fn expire_query_sessions(&mut self) {
        self.query_sessions.retain(|_, cursor| cursor.last_accessed_at.elapsed() <= QUERY_SESSION_IDLE_TIMEOUT);
    }

    pub async fn execute_statements(
        &mut self,
        statements: Vec<String>,
        database: &str,
        timeout_secs: u64,
        token: &CancellationToken,
    ) -> Result<QueryResult> {
        let start = Instant::now();
        if !database.trim().is_empty() {
            self.use_database(database, token, timeout_secs).await?;
        }
        let mut affected_rows = 0i64;
        for statement in &statements {
            let sql = trim_sql(statement);
            if sql.is_empty() {
                continue;
            }
            let result_set = cancellable(token, timeout_secs, self.require_connection()?.query(sql)).await?;
            affected_rows += i64::from(result_set.affected_rows());
        }
        if statements.iter().any(|statement| may_change_metadata(statement)) {
            invalidate_table_snapshots();
        }
        Ok(QueryResult {
            columns: Vec::new(),
            column_types: Vec::new(),
            rows: Vec::new(),
            affected_rows,
            execution_time_ms: start.elapsed().as_millis() as i64,
            truncated: false,
        })
    }

    pub async fn get_explain_info(&self, sql: &str, token: &CancellationToken, timeout_secs: u64) -> Result<String> {
        let sql = trim_sql(sql);
        if sql.is_empty() {
            bail!("SQL is required");
        }
        let rows = self.query_rows(&format!("EXPLAIN {sql}"), token, timeout_secs).await?;
        Ok(rows
            .into_iter()
            .map(|row| row.iter().map(display_json_value).collect::<Vec<_>>().join("\t"))
            .collect::<Vec<_>>()
            .join("\n"))
    }

    async fn prepare_database(&mut self, options: &QueryOptions, token: &CancellationToken) -> Result<()> {
        let database = if options.schema.trim().is_empty() { options.database.trim() } else { options.schema.trim() };
        if database.is_empty() || database == self.current_database {
            return Ok(());
        }
        self.use_database(database, token, options.timeout_secs).await
    }

    async fn use_database(&mut self, database: &str, token: &CancellationToken, timeout_secs: u64) -> Result<()> {
        let database = validate_database_name(database)?;
        let sql = format!("USE {}", database_identifier(database));
        cancellable(token, timeout_secs, self.require_connection()?.exec(sql)).await?;
        self.current_database = database.to_string();
        Ok(())
    }

    async fn start_cursor(
        &self,
        sql: &str,
        max_rows: usize,
        token: &CancellationToken,
        timeout_secs: u64,
    ) -> Result<QueryCursor> {
        let sql = trim_sql(sql);
        if sql.is_empty() {
            bail!("SQL is required");
        }
        let result_set = cancellable(token, timeout_secs, self.require_connection()?.query(sql)).await?;
        let timezone = result_set.timezone().map(TimestampZone::Iana);
        let columns = result_set.fields().iter().map(|field| field.name().to_string()).collect();
        let column_types = result_set.fields().iter().map(|field| field.ty().name().to_string()).collect();
        let affected_rows = i64::from(result_set.affected_rows());
        Ok(QueryCursor {
            result_set,
            timezone,
            session_timezone: self.session_timezone,
            columns,
            column_types,
            affected_rows,
            max_rows,
            rows_read: 0,
            pending_block: None,
            pending_row_index: 0,
            pending_row: None,
            last_accessed_at: Instant::now(),
        })
    }

    async fn query_rows(&self, sql: &str, token: &CancellationToken, timeout_secs: u64) -> Result<Vec<Vec<Value>>> {
        let mut cursor = self.start_cursor(sql, usize::MAX, token, timeout_secs).await?;
        let mut rows = Vec::new();
        while let Some(row) = cursor.next_row(token, timeout_secs).await? {
            rows.push(row);
        }
        Ok(rows)
    }

    async fn all_tables(&self, database: &str, token: &CancellationToken) -> Result<Arc<Vec<TableInfo>>> {
        let cache_key = self.table_cache_key(database);
        let generation = METADATA_GENERATION.load(Ordering::Relaxed);
        if let Some(tables) = cached_table_snapshot(&cache_key, generation) {
            return Ok(tables);
        }
        let mut tables = self
            .query_tables(&format!("SHOW {}STABLES", quote_qualified_prefix(database)), "STABLE", false, token)
            .await?;
        if uses_information_schema_tables(self.server_version.as_deref()) {
            tables.extend(self.query_information_schema_tables(database, token).await?);
        } else {
            // Column 4 of 2.x's SHOW TABLES is the parent super table name, so no extra metadata scan is needed.
            tables.extend(
                self.query_tables(&format!("SHOW {}TABLES", quote_qualified_prefix(database)), "TABLE", true, token)
                    .await?,
            );
        }
        let mut seen = HashSet::new();
        tables.retain(|table| seen.insert(format!("{}:{}", table.table_type, table.name)));
        sort_tables_for_hierarchy(&mut tables);
        let tables = Arc::new(tables);
        store_table_snapshot(&cache_key, generation, tables.clone());
        Ok(tables)
    }

    /// Snapshot cache key: connection fingerprint + database name.
    ///
    /// One agent process may serve several connections, so connection details must be part of the key; the password is
    /// left out so credentials don't stay in process-global state.
    fn table_cache_key(&self, database: &str) -> String {
        format!(
            "{}|{}|{}|{}|{}|{}|{}",
            self.params.host,
            self.params.port,
            self.params.username,
            database,
            self.params.connection_string,
            self.params.url_params,
            self.params.ssl
        )
    }

    /// Reads the regular and child tables of a database together with their parent super table name.
    ///
    /// One scan of `information_schema.ins_tables` yields both the table name and `stable_name`,
    /// avoiding `SHOW TABLES` followed by a full `ins_tables` scan to fill in parents (the main cost on large databases).
    /// On failure the query is retried once instead of falling back to `SHOW TABLES`: 3.x's `SHOW TABLES` has no
    /// `stable_name`, so falling back would change the sort key from "grouped by super table" to "by table name", which is exactly
    /// what causes duplicated or missing tables while paging. If it still fails, the error goes to the caller so the sidebar shows an error instead of an incomplete list.
    async fn query_information_schema_tables(
        &self,
        database: &str,
        token: &CancellationToken,
    ) -> Result<Vec<TableInfo>> {
        let sql = format!(
            "SELECT table_name, stable_name FROM information_schema.ins_tables WHERE db_name = {}",
            quote_literal(database)
        );
        Ok(tables_from_information_schema_rows(self.query_rows_with_retry(&sql, token).await?))
    }

    async fn query_tables(
        &self,
        sql: &str,
        table_type: &str,
        includes_stable_name: bool,
        token: &CancellationToken,
    ) -> Result<Vec<TableInfo>> {
        let rows = self.query_rows(sql, token, 0).await?;
        Ok(rows.into_iter().filter_map(|row| table_from_show_row(row, table_type, includes_stable_name)).collect())
    }

    async fn get_create_sql(
        &self,
        database: &str,
        name: &str,
        object_type: &str,
        token: &CancellationToken,
    ) -> Result<String> {
        let show_type = match object_type.trim().to_ascii_uppercase().as_str() {
            "STABLE" | "SUPER TABLE" | "SUPERTABLE" => "STABLE",
            "TABLE" | "BASE TABLE" | "CHILD TABLE" => "TABLE",
            _ => return Ok(String::new()),
        };
        let database = effective_database(database, &self.current_database)?;
        let rows = match self
            .query_rows(&format!("SHOW CREATE {show_type} {}", qualified_name(database, name)), token, 0)
            .await
        {
            Ok(rows) => rows,
            Err(error) if token.is_cancelled() => return Err(error),
            Err(_) => return Ok(String::new()),
        };
        let Some(row) = rows.first() else {
            return Ok(String::new());
        };
        for value in row.iter().skip(1) {
            if let Some(value) = json_text(value) {
                if value.to_ascii_uppercase().contains("CREATE") {
                    return Ok(value.to_string());
                }
            }
        }
        Ok(row.last().and_then(json_text).unwrap_or_default().to_string())
    }

    fn require_connection(&self) -> Result<&Taos> {
        self.connection.as_ref().ok_or_else(|| anyhow!("not connected"))
    }
}

impl QueryCursor {
    async fn next_row(&mut self, token: &CancellationToken, timeout_secs: u64) -> Result<Option<Vec<Value>>> {
        if self.rows_read >= self.max_rows {
            return Ok(None);
        }
        if let Some(row) = self.pending_row.take() {
            self.rows_read += 1;
            return Ok(Some(row));
        }
        let row = self.next_raw_row(token, timeout_secs).await?;
        if row.is_some() {
            self.rows_read += 1;
        }
        Ok(row)
    }

    async fn prepare_next_page(&mut self, token: &CancellationToken, timeout_secs: u64) -> Result<(bool, bool)> {
        if self.rows_read >= self.max_rows {
            return Ok((false, self.next_raw_row(token, timeout_secs).await?.is_some()));
        }
        if self.pending_row.is_some() {
            return Ok((true, false));
        }
        self.pending_row = self.next_raw_row(token, timeout_secs).await?;
        Ok((self.pending_row.is_some(), false))
    }

    fn remaining_limit(&self) -> usize {
        self.max_rows.saturating_sub(self.rows_read)
    }

    async fn next_raw_row(&mut self, token: &CancellationToken, timeout_secs: u64) -> Result<Option<Vec<Value>>> {
        loop {
            if let Some(block) = &self.pending_block {
                if self.pending_row_index < block.nrows() {
                    let timezone = preferred_timezone(
                        self.timezone,
                        block.timezone().map(TimestampZone::Iana),
                        self.session_timezone,
                    );
                    let row_index = self.pending_row_index;
                    self.pending_row_index += 1;
                    let row = (0..block.ncols())
                        .map(|column| {
                            block
                                .get_ref(row_index, column)
                                .map(|value| borrowed_value_to_json(value, timezone))
                                .unwrap_or(Value::Null)
                        })
                        .collect();
                    return Ok(Some(row));
                }
            }
            self.pending_block = None;
            self.pending_row_index = 0;
            let block =
                cancellable(token, timeout_secs, poll_fn(|context| self.result_set.fetch_raw_block(context))).await?;
            match block {
                Some(block) if block.nrows() > 0 => self.pending_block = Some(block),
                Some(_) => continue,
                None => return Ok(None),
            }
        }
    }
}

async fn read_cursor_page(
    cursor: &mut QueryCursor,
    page_size: usize,
    token: &CancellationToken,
    timeout_secs: u64,
) -> Result<QueryPageResult> {
    let mut rows = Vec::with_capacity(page_size);
    while rows.len() < page_size {
        let Some(row) = cursor.next_row(token, timeout_secs).await? else {
            break;
        };
        rows.push(row);
    }
    Ok(QueryPageResult {
        columns: cursor.columns.clone(),
        column_types: cursor.column_types.clone(),
        rows,
        affected_rows: cursor.affected_rows,
        execution_time_ms: 0,
        truncated: false,
        session_id: None,
        has_more: false,
    })
}

async fn query_scalar_string(
    connection: &Taos,
    sql: &str,
    token: &CancellationToken,
    timeout_secs: u64,
) -> Result<String> {
    let mut result = cancellable(token, timeout_secs, connection.query(sql)).await?;
    let timezone = result.timezone().map(TimestampZone::Iana);
    loop {
        let block = cancellable(token, timeout_secs, poll_fn(|context| result.fetch_raw_block(context))).await?;
        let Some(block) = block else {
            bail!("TDengine query returned no rows");
        };
        if block.nrows() == 0 || block.ncols() == 0 {
            continue;
        }
        let value = block.get_ref(0, 0).ok_or_else(|| anyhow!("TDengine query returned an empty value"))?;
        return match borrowed_value_to_json(
            value,
            preferred_timezone(timezone, block.timezone().map(TimestampZone::Iana), None),
        ) {
            Value::String(value) => Ok(value),
            value => Ok(value.to_string()),
        };
    }
}

fn preferred_timezone(
    query_timezone: Option<TimestampZone>,
    block_timezone: Option<TimestampZone>,
    session_timezone: Option<TimestampZone>,
) -> Option<TimestampZone> {
    query_timezone.or(block_timezone).or(session_timezone)
}

fn parse_server_time_zone(value: &str) -> Option<TimestampZone> {
    if let Some(name) = value.split_whitespace().next() {
        if let Ok(timezone) = name.parse::<Tz>() {
            return Some(TimestampZone::Iana(timezone));
        }
    }
    parse_offset_zone(value).map(TimestampZone::Fixed)
}

/// TDengine often describes the server time zone as `CST (+0800)`: the first word is not an IANA name,
/// but the UTC offset in parentheses is enough to recover the correct wall-clock time. Returns None when no offset is found.
fn parse_offset_zone(value: &str) -> Option<FixedOffset> {
    for (position, character) in value.char_indices() {
        if character != '+' && character != '-' {
            continue;
        }
        // Only accept an offset at the start, after whitespace, or inside parentheses (`+0800` / `CST (+0800)`),
        // so other hyphenated text in the time zone description isn't misread as an offset.
        let preceded_by_boundary =
            position == 0 || value[..position].ends_with(char::is_whitespace) || value[..position].ends_with('(');
        if !preceded_by_boundary {
            continue;
        }
        if let Some(offset) = parse_offset_at(value, position, character) {
            return Some(offset);
        }
    }
    None
}

fn parse_offset_at(value: &str, position: usize, sign: char) -> Option<FixedOffset> {
    let rest = &value[position + 1..];
    if rest.len() < 2 {
        return None;
    }
    // Hours must be two digits (`+0800` / `+08:00`); single-digit forms are not guessed.
    let (hours_text, after_hours) = rest.split_at(2);
    if !hours_text.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let hours: i32 = hours_text.parse().ok()?;
    let minutes = if let Some(after_colon) = after_hours.strip_prefix(':') {
        // `+HH:MM`: minutes must be exactly two digits and not followed by another digit.
        let (minutes_text, trailing) = after_colon.split_at_checked(2)?;
        if !minutes_text.bytes().all(|byte| byte.is_ascii_digit())
            || trailing.bytes().next().is_some_and(|byte| byte.is_ascii_digit())
        {
            return None;
        }
        minutes_text.parse().ok()?
    } else if after_hours.len() >= 2 && after_hours.as_bytes()[..2].iter().all(u8::is_ascii_digit) {
        // `+HHMM`: minutes must also be two digits and not followed by a digit or colon.
        let (minutes_text, trailing) = after_hours.split_at(2);
        if let Some(byte) = trailing.bytes().next() {
            if byte.is_ascii_digit() || byte == b':' {
                return None;
            }
        }
        minutes_text.parse().ok()?
    } else {
        0
    };
    if hours > 23 || minutes > 59 {
        return None;
    }
    let seconds = hours * 3600 + minutes * 60;
    FixedOffset::east_opt(if sign == '-' { -seconds } else { seconds })
}

async fn cancellable<T, F>(token: &CancellationToken, timeout_secs: u64, future: F) -> Result<T>
where
    F: Future<Output = taos::RawResult<T>>,
{
    tokio::pin!(future);
    let operation = async {
        if timeout_secs == 0 {
            future.await.map_err(anyhow::Error::from)
        } else {
            timeout(Duration::from_secs(timeout_secs), future)
                .await
                .map_err(|_| anyhow!("TDengine operation timed out after {timeout_secs} seconds"))?
                .map_err(anyhow::Error::from)
        }
    };
    tokio::select! {
        _ = token.cancelled() => bail!("TDengine operation was cancelled"),
        result = operation => result,
    }
}

fn effective_database<'a>(requested: &'a str, current: &'a str) -> Result<&'a str> {
    let requested = requested.trim();
    if !requested.is_empty() {
        return validate_database_name(requested);
    }
    let current = current.trim();
    if current.is_empty() {
        bail!("TDengine database is required");
    }
    validate_database_name(current)
}

fn validate_database_name(value: &str) -> Result<&str> {
    let value = value.trim();
    let mut chars = value.chars();
    let valid_start = chars.next().is_some_and(|char| char == '_' || char.is_ascii_alphabetic());
    if !valid_start || !chars.all(|char| matches!(char, '_' | '-') || char.is_ascii_alphanumeric()) {
        bail!("invalid TDengine database name: {value}");
    }
    Ok(value)
}

fn table_from_show_row(row: Vec<Value>, table_type: &str, includes_stable_name: bool) -> Option<TableInfo> {
    let name = row.first().and_then(json_text)?.to_string();
    let parent_name = includes_stable_name
        .then(|| row.get(3).and_then(json_text).map(str::trim).filter(|value| !value.is_empty()).map(str::to_string))
        .flatten();
    Some(TableInfo { name, table_type: table_type.to_string(), comment: None, parent_schema: None, parent_name })
}

/// Converts the two-column result of `information_schema.ins_tables` (`table_name`, `stable_name`) into table info.
///
/// An empty `stable_name` means a regular table that belongs to no super table; blank values count as empty so whitespace isn't taken as a parent name.
/// This result serves as both the table list and the parent mapping, so no extra `ins_tables` scan is needed.
fn tables_from_information_schema_rows(rows: Vec<Vec<Value>>) -> Vec<TableInfo> {
    rows.into_iter()
        .filter_map(|row| {
            let name = row.first().and_then(json_text)?;
            if name.is_empty() {
                return None;
            }
            let parent_name =
                row.get(1).and_then(json_text).map(str::trim).filter(|value| !value.is_empty()).map(str::to_string);
            Some(TableInfo {
                name: name.to_string(),
                table_type: "TABLE".to_string(),
                comment: None,
                parent_schema: None,
                parent_name,
            })
        })
        .collect()
}

fn parse_describe_columns(rows: Vec<Vec<Value>>) -> Vec<ColumnInfo> {
    rows.into_iter()
        .enumerate()
        .filter_map(|(index, row)| {
            let name = row.first().and_then(json_text)?.to_string();
            let data_type = row.get(1).and_then(json_text).unwrap_or_default().to_string();
            let note = row.get(3).and_then(json_text).map(str::to_string);
            let is_tag = note.as_deref().is_some_and(|note| note.to_ascii_uppercase().contains("TAG"));
            let is_primary_key = !is_tag
                && (index == 0
                    || note.as_deref().is_some_and(|note| note.to_ascii_uppercase().contains("COMPOSITE KEY")));
            Some(ColumnInfo {
                name,
                data_type: data_type.clone(),
                is_nullable: !is_primary_key,
                column_default: None,
                is_primary_key,
                extra: note,
                comment: is_tag.then(|| "TAG".to_string()),
                numeric_precision: type_numbers(&data_type, "decimal").map(|(precision, _)| precision),
                numeric_scale: type_numbers(&data_type, "decimal").and_then(|(_, scale)| scale),
                character_maximum_length: character_length(&data_type),
            })
        })
        .collect()
}

fn type_numbers(data_type: &str, expected: &str) -> Option<(u32, Option<u32>)> {
    let lower = data_type.trim().to_ascii_lowercase();
    if !(lower.starts_with(expected) || (expected == "decimal" && lower.starts_with("numeric"))) {
        return None;
    }
    let values = lower.strip_prefix(expected).or_else(|| lower.strip_prefix("numeric"))?.trim();
    let inner = values.strip_prefix('(')?.strip_suffix(')')?;
    let mut values = inner.split(',').map(str::trim);
    let precision = values.next()?.parse().ok()?;
    let scale = values.next().and_then(|value| value.parse().ok());
    Some((precision, scale))
}

fn character_length(data_type: &str) -> Option<u32> {
    let lower = data_type.trim().to_ascii_lowercase();
    ["binary", "nchar", "varchar", "varbinary", "geometry", "blob", "mediumblob"]
        .iter()
        .find_map(|prefix| type_numbers(&lower, prefix).map(|(length, _)| length))
}

fn filter_tables(tables: &[TableInfo], constraints: &MetadataListConstraints) -> Vec<TableInfo> {
    let filter = constraints.filter.trim().to_ascii_lowercase();
    let mut skipped = 0usize;
    let limit = if constraints.limit == 0 { usize::MAX } else { constraints.limit };
    tables
        .iter()
        .filter(|table| table_type_allowed(&constraints.object_types, &table.table_type))
        .filter(|table| {
            text_matches(&table.name, &filter)
                || table.comment.as_deref().is_some_and(|comment| text_matches(comment, &filter))
        })
        .filter(|_| {
            let include = skipped >= constraints.offset;
            skipped += 1;
            include
        })
        .take(limit)
        .cloned()
        .collect()
}

fn table_type_allowed(object_types: &[String], table_type: &str) -> bool {
    object_types.is_empty()
        || object_types
            .iter()
            .map(|value| normalize_object_type(value))
            .any(|value| value == normalize_object_type(table_type))
}

fn normalize_object_type(value: &str) -> String {
    let upper = value.trim().to_ascii_uppercase().replace(' ', "_");
    if upper == "STABLE" || upper == "BASE_TABLE" || upper.contains("TABLE") {
        "TABLE".into()
    } else if upper.contains("VIEW") {
        "VIEW".into()
    } else {
        upper
    }
}

fn text_matches(candidate: &str, filter: &str) -> bool {
    if filter.is_empty() {
        return true;
    }
    let candidate = candidate.to_ascii_lowercase();
    candidate.contains(filter) || (filter.chars().count() >= 2 && fuzzy_subsequence_matches(&candidate, filter))
}

fn fuzzy_subsequence_matches(candidate: &str, expected: &str) -> bool {
    let mut candidate = candidate.chars();
    expected.chars().all(|expected| candidate.by_ref().any(|value| value == expected))
}

fn completion_matches(candidate: &str, request: &CompletionAssistantRequest) -> bool {
    let mask = request.mask.trim();
    if mask.is_empty() {
        return true;
    }
    if request.case_sensitive {
        completion_match_mode(candidate, mask, &request.match_mode)
    } else {
        completion_match_mode(&candidate.to_ascii_lowercase(), &mask.to_ascii_lowercase(), &request.match_mode)
    }
}

fn completion_match_mode(candidate: &str, mask: &str, mode: &str) -> bool {
    match mode.trim().to_ascii_lowercase().as_str() {
        "prefix" => candidate.starts_with(mask),
        "exact" => candidate == mask,
        "subsequence" | "fuzzy" => fuzzy_subsequence_matches(candidate, mask),
        _ => candidate.contains(mask) || fuzzy_subsequence_matches(candidate, mask),
    }
}

/// Sorts the metadata snapshot: all root tables (super tables STABLE and regular parentless TABLE) come first,
/// followed by the child tables of each super table (grouped by super table, sorted by child table name within a group).
///
/// Fixes #13728: in TDengine, interleaving child tables right after their super table meant that when one super table had
/// many child tables (998 or even tens of thousands), the sidebar's first page of 1000 rows
/// pushed later super tables (the third and beyond) past row 1000, so they went missing from the sidebar.
/// Sorting root tables first puts every super table and regular table on the first page; child tables are attached afterwards.
fn sort_tables_for_hierarchy(tables: &mut [TableInfo]) {
    tables.sort_by(|left, right| {
        left.parent_name.is_some().cmp(&right.parent_name.is_some()).then_with(|| {
            if left.parent_name.is_none() {
                left.name.to_ascii_lowercase().cmp(&right.name.to_ascii_lowercase())
            } else {
                let left_group = left.parent_name.as_deref().unwrap_or(&left.name).to_ascii_lowercase();
                let right_group = right.parent_name.as_deref().unwrap_or(&right.name).to_ascii_lowercase();
                left_group
                    .cmp(&right_group)
                    .then_with(|| left.name.to_ascii_lowercase().cmp(&right.name.to_ascii_lowercase()))
            }
        })
    });
}

/// From 3.x, `SHOW TABLES` returns only 3 columns (no `stable_name`), so `information_schema` is required;
/// 2.x keeps using `SHOW TABLES` to avoid a query that is bound to fail. If version detection fails, treat it as 3.x.
fn uses_information_schema_tables(server_version: Option<&str>) -> bool {
    let major =
        server_version.and_then(|version| version.split('.').next()).and_then(|major| major.parse::<u32>().ok());
    matches!(major, None | Some(3..))
}

/// Reads an unexpired table snapshot; only the `Arc` is cloned, not the list itself.
fn cached_table_snapshot(cache_key: &str, generation: u64) -> Option<Arc<Vec<TableInfo>>> {
    let snapshots = TABLE_SNAPSHOTS.lock().expect("TDengine table snapshot cache lock poisoned");
    let snapshot = snapshots.get(cache_key)?;
    (snapshot.generation == generation && snapshot.loaded_at.elapsed() < TABLE_CACHE_TTL)
        .then(|| snapshot.tables.clone())
}

/// Stores a table snapshot and prunes expired entries so the cache doesn't grow without bound in a long-running process.
fn store_table_snapshot(cache_key: &str, generation: u64, tables: Arc<Vec<TableInfo>>) {
    let mut snapshots = TABLE_SNAPSHOTS.lock().expect("TDengine table snapshot cache lock poisoned");
    snapshots.retain(|_, snapshot| snapshot.loaded_at.elapsed() < TABLE_CACHE_TTL);
    snapshots.insert(cache_key.to_string(), TableSnapshot { loaded_at: Instant::now(), generation, tables });
}

/// Called after metadata-changing SQL succeeds: invalidates the table snapshots of every session in this process.
fn invalidate_table_snapshots() {
    METADATA_GENERATION.fetch_add(1, Ordering::Relaxed);
}

fn build_fallback_table_ddl(database: &str, table: &str, columns: &[ColumnInfo]) -> String {
    let definitions = columns
        .iter()
        .filter(|column| column.comment.as_deref() != Some("TAG"))
        .map(|column| format!("  {} {}", quote_identifier(&column.name), column.data_type))
        .collect::<Vec<_>>()
        .join(",\n");
    format!("CREATE TABLE {} (\n{}\n);", qualified_name(database, table), definitions)
}

fn quote_identifier(value: &str) -> String {
    format!("`{}`", value.replace('`', "``"))
}

fn quote_literal(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

fn database_identifier(database: &str) -> String {
    if database.contains('-') {
        quote_identifier(database)
    } else {
        database.to_string()
    }
}

fn quote_qualified_prefix(database: &str) -> String {
    let database = database.trim();
    if database.is_empty() {
        String::new()
    } else {
        format!("{}.", database_identifier(database))
    }
}

fn qualified_name(database: &str, name: &str) -> String {
    format!("{}{}", quote_qualified_prefix(database), quote_identifier(name))
}

fn json_text(value: &Value) -> Option<&str> {
    match value {
        Value::String(value) => Some(value),
        _ => None,
    }
}

fn display_json_value(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::String(value) => value.clone(),
        value => value.to_string(),
    }
}

fn non_empty(value: &str) -> Option<String> {
    (!value.trim().is_empty()).then(|| value.trim().to_string())
}

fn is_system_database(value: &str) -> bool {
    value.eq_ignore_ascii_case("information_schema") || value.eq_ignore_ascii_case("performance_schema")
}

fn may_change_metadata(sql: &str) -> bool {
    let normalized = sql.trim().to_ascii_lowercase();
    ["create ", "drop ", "alter ", "rename ", "truncate "].iter().any(|prefix| normalized.starts_with(prefix))
}

fn trim_sql(sql: &str) -> &str {
    sql.trim().trim_end_matches(';').trim_end()
}

fn normalized_max_rows(max_rows: usize) -> usize {
    if max_rows == 0 {
        DEFAULT_MAX_ROWS
    } else {
        max_rows
    }
}

fn normalized_page_size(page_size: usize, fetch_size: usize, max_rows: usize) -> usize {
    let page_size = if page_size > 0 {
        page_size
    } else if fetch_size > 0 {
        fetch_size
    } else {
        500
    };
    page_size.min(max_rows.max(1))
}

fn connect_timeout(params: &ConnectParams) -> Duration {
    if params.connect_timeout_secs == 0 {
        DEFAULT_CONNECT_TIMEOUT
    } else {
        Duration::from_secs(params.connect_timeout_secs)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn filters_names_with_substrings_and_subsequences() {
        assert!(text_matches("sensor_metrics", "metrics"));
        assert!(text_matches("sensor_metrics", "snm"));
        assert!(!text_matches("sensor_metrics", "xyz"));
    }

    #[test]
    fn prefers_query_timezone_and_falls_back_to_block_timezone() {
        assert_eq!(
            preferred_timezone(
                Some(TimestampZone::Iana(chrono_tz::UTC)),
                Some(TimestampZone::Iana(chrono_tz::Asia::Tokyo)),
                Some(TimestampZone::Iana(chrono_tz::Asia::Shanghai))
            ),
            Some(TimestampZone::Iana(chrono_tz::UTC))
        );
        assert_eq!(
            preferred_timezone(
                None,
                Some(TimestampZone::Iana(chrono_tz::Asia::Tokyo)),
                Some(TimestampZone::Iana(chrono_tz::Asia::Shanghai))
            ),
            Some(TimestampZone::Iana(chrono_tz::Asia::Tokyo))
        );
        assert_eq!(
            preferred_timezone(None, None, Some(TimestampZone::Iana(chrono_tz::Asia::Shanghai))),
            Some(TimestampZone::Iana(chrono_tz::Asia::Shanghai))
        );
        assert_eq!(preferred_timezone(None, None, None), None);
    }

    #[test]
    fn parses_tdengine_timezone_description() {
        assert_eq!(
            parse_server_time_zone("Asia/Shanghai (CST, +0800)"),
            Some(TimestampZone::Iana(chrono_tz::Asia::Shanghai))
        );
        assert_eq!(parse_server_time_zone("Etc/UTC (UTC, +0000)"), Some(TimestampZone::Iana(chrono_tz::Etc::UTC)));
        let east_eight = FixedOffset::east_opt(8 * 3600).unwrap();
        assert_eq!(parse_server_time_zone("CST (+0800)"), Some(TimestampZone::Fixed(east_eight)));
        assert_eq!(parse_server_time_zone("unknown (+0800)"), Some(TimestampZone::Fixed(east_eight)));
        assert_eq!(parse_server_time_zone("+08:00"), Some(TimestampZone::Fixed(east_eight)));
        assert_eq!(parse_server_time_zone("+08"), Some(TimestampZone::Fixed(east_eight)));
        assert_eq!(
            parse_server_time_zone("CST (-0530)"),
            Some(TimestampZone::Fixed(FixedOffset::east_opt(-(5 * 3600 + 30 * 60)).unwrap()))
        );
        assert_eq!(
            parse_server_time_zone("-0530"),
            Some(TimestampZone::Fixed(FixedOffset::east_opt(-(5 * 3600 + 30 * 60)).unwrap()))
        );
        let zero = FixedOffset::east_opt(0).unwrap();
        assert_eq!(parse_server_time_zone("+0000"), Some(TimestampZone::Fixed(zero)));
        assert_eq!(parse_server_time_zone("-0000"), Some(TimestampZone::Fixed(zero)));
        assert_eq!(parse_server_time_zone("中国标准时间 (+08:00)"), Some(TimestampZone::Fixed(east_eight)));
        assert_eq!(parse_server_time_zone("a + +0800"), Some(TimestampZone::Fixed(east_eight)));
        assert_eq!(parse_server_time_zone("CST (+0800) other (+0900)"), Some(TimestampZone::Fixed(east_eight)));
        // Invalid offset forms are never guessed; the existing UTC rendering is kept.
        assert_eq!(parse_server_time_zone("+8"), None);
        assert_eq!(parse_server_time_zone("+08:5"), None);
        assert_eq!(parse_server_time_zone("+24:00"), None);
        assert_eq!(parse_server_time_zone("+08:60"), None);
        assert_eq!(parse_server_time_zone("+0800:30"), None);
        assert_eq!(parse_server_time_zone("GMT+0800"), None);
        assert_eq!(parse_server_time_zone("UTC+8"), None);
        assert_eq!(parse_server_time_zone(""), None);
        assert_eq!(parse_server_time_zone("CST"), None);
    }

    #[test]
    fn sorts_stables_before_their_children() {
        let mut tables = vec![
            TableInfo {
                name: "d2".into(),
                table_type: "TABLE".into(),
                comment: None,
                parent_schema: None,
                parent_name: Some("meters".into()),
            },
            TableInfo {
                name: "meters".into(),
                table_type: "STABLE".into(),
                comment: None,
                parent_schema: None,
                parent_name: None,
            },
            TableInfo {
                name: "d1".into(),
                table_type: "TABLE".into(),
                comment: None,
                parent_schema: None,
                parent_name: Some("meters".into()),
            },
        ];
        sort_tables_for_hierarchy(&mut tables);
        assert_eq!(tables.iter().map(|table| table.name.as_str()).collect::<Vec<_>>(), vec!["meters", "d1", "d2"]);
    }

    #[test]
    fn sorts_supertables_before_child_tables_preventing_page_truncation() {
        // #13728: 3 super tables, stable_b has 998 child tables;
        // with the old ordering (child tables right after stable_b), stable_c past table 1000 would be pushed to the next page.
        let mut tables = vec![
            TableInfo {
                name: "stable_a".into(),
                table_type: "STABLE".into(),
                comment: None,
                parent_schema: None,
                parent_name: None,
            },
            TableInfo {
                name: "stable_b".into(),
                table_type: "STABLE".into(),
                comment: None,
                parent_schema: None,
                parent_name: None,
            },
            TableInfo {
                name: "stable_c".into(),
                table_type: "STABLE".into(),
                comment: None,
                parent_schema: None,
                parent_name: None,
            },
        ];
        for i in 0..998 {
            tables.push(TableInfo {
                name: format!("sub_{:04}", i),
                table_type: "TABLE".into(),
                comment: None,
                parent_schema: None,
                parent_name: Some("stable_b".into()),
            });
        }
        sort_tables_for_hierarchy(&mut tables);
        // All super tables must come first, not be pushed off the page by the previous super table's child tables
        assert_eq!(tables[0].name, "stable_a");
        assert_eq!(tables[1].name, "stable_b");
        assert_eq!(tables[2].name, "stable_c");
        assert_eq!(tables[3].name, "sub_0000");
        assert_eq!(tables[1000].name, "sub_0997");

        let first_page = filter_tables(
            &tables,
            &MetadataListConstraints { limit: 1000, offset: 0, ..MetadataListConstraints::default() },
        );
        let first_page_names: Vec<&str> = first_page.iter().map(|t| t.name.as_str()).collect();
        assert!(first_page_names.contains(&"stable_a"));
        assert!(first_page_names.contains(&"stable_b"));
        assert!(first_page_names.contains(&"stable_c"));
    }

    #[test]
    fn parses_tdengine_describe_metadata() {
        let columns = parse_describe_columns(vec![
            vec![json!("ts"), json!("TIMESTAMP"), json!(8), json!("")],
            vec![json!("device"), json!("VARCHAR(64)"), json!(64), json!("COMPOSITE KEY")],
            vec![json!("location"), json!("NCHAR(32)"), json!(32), json!("TAG")],
            vec![json!("reading"), json!("DECIMAL(20, 4)"), json!(16), Value::Null],
        ]);
        assert!(columns[0].is_primary_key);
        assert!(columns[1].is_primary_key);
        assert_eq!(columns[2].comment.as_deref(), Some("TAG"));
        assert_eq!(columns[2].character_maximum_length, Some(32));
        assert_eq!(columns[3].numeric_precision, Some(20));
        assert_eq!(columns[3].numeric_scale, Some(4));
    }

    #[test]
    fn converts_legacy_show_rows_to_hierarchy() {
        let table =
            table_from_show_row(vec![json!("d1001"), json!("x"), json!("x"), json!("meters")], "TABLE", true).unwrap();
        assert_eq!(table.parent_name.as_deref(), Some("meters"));
    }

    #[test]
    fn maps_information_schema_rows_to_child_tables() {
        let tables = tables_from_information_schema_rows(vec![
            vec![json!("d1"), json!("meters")],
            vec![json!("plain"), json!("")],
            vec![json!("padded"), json!("   ")],
            vec![json!("d2"), Value::Null],
            vec![Value::Null, json!("meters")],
        ]);
        assert_eq!(tables.len(), 4);
        assert!(tables.iter().all(|table| table.table_type == "TABLE"));
        assert_eq!(tables[0].parent_name.as_deref(), Some("meters"));
        assert_eq!(tables[1].parent_name, None);
        assert_eq!(tables[2].parent_name, None);
        assert_eq!(tables[3].parent_name, None);
    }

    #[test]
    fn pages_over_sorted_snapshot_without_gaps_or_overlaps() {
        let table = |name: &str, parent: Option<&str>| TableInfo {
            name: name.into(),
            table_type: "TABLE".into(),
            comment: None,
            parent_schema: None,
            parent_name: parent.map(str::to_string),
        };
        let mut snapshot = vec![
            table("meters", None),
            table("d2", Some("meters")),
            table("d1", Some("meters")),
            table("logs", None),
            table("d3", Some("meters")),
        ];
        sort_tables_for_hierarchy(&mut snapshot);

        let mut paged = Vec::new();
        let page_size = 2;
        for offset in (0..snapshot.len()).step_by(page_size) {
            let page = filter_tables(
                &snapshot,
                &MetadataListConstraints { limit: page_size, offset, ..MetadataListConstraints::default() },
            );
            paged.extend(page.into_iter().map(|table| table.name));
        }
        assert_eq!(paged, snapshot.iter().map(|table| table.name.clone()).collect::<Vec<_>>());
    }

    #[test]
    fn routes_table_metadata_by_server_version() {
        // 3.x and failed detection both use information_schema (SHOW TABLES lacks stable_name).
        assert!(uses_information_schema_tables(Some("3.2.3.0")));
        assert!(uses_information_schema_tables(Some("3.0.0.0")));
        assert!(uses_information_schema_tables(None));
        // 2.x keeps using SHOW TABLES to avoid a query that is bound to fail.
        assert!(!uses_information_schema_tables(Some("2.6.0.0")));
    }

    #[test]
    fn drops_snapshots_when_metadata_generation_changes() {
        let key = "test|generation|tdengine";
        store_table_snapshot(key, 7, Arc::new(vec![]));
        assert!(cached_table_snapshot(key, 7).is_some());
        assert!(cached_table_snapshot(key, 8).is_none());
    }

    #[test]
    fn quotes_hyphenated_database_names_in_metadata_sql() {
        let cases = [("Power_1", "Power_1"), ("aa-bb", "`aa-bb`"), ("dt-device-data", "`dt-device-data`")];
        for (name, identifier) in cases {
            let database = effective_database(name, "").unwrap();
            assert_eq!(database, name);
            assert_eq!(effective_database("", database).unwrap(), name);
            assert_eq!(quote_qualified_prefix(database), format!("{identifier}."));
            assert_eq!(qualified_name(database, "meters"), format!("{identifier}.`meters`"));
        }
    }

    #[test]
    fn rejects_invalid_database_names() {
        for name in ["", "aa.bb", "aa`bb", "aa bb", "power; DROP DATABASE other"] {
            assert!(validate_database_name(name).is_err(), "{name}");
        }
    }

    #[tokio::test]
    async fn cancellable_stops_pending_connector_operations() {
        let token = CancellationToken::new();
        token.cancel();
        let error = cancellable(&token, 0, std::future::pending::<taos::RawResult<()>>()).await.unwrap_err();
        assert!(error.to_string().contains("cancelled"));
    }
}
