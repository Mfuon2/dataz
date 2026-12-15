use std::any::TypeId;

fn assert_same_type<Legacy: 'static, Extracted: 'static>() {
    assert_eq!(TypeId::of::<Legacy>(), TypeId::of::<Extracted>());
}

#[test]
fn extracted_crates_preserve_legacy_type_identity() {
    assert_same_type::<
        dataz_core::models::connection::ConnectionConfig,
        dataz_types::models::connection::ConnectionConfig,
    >();
    assert_same_type::<dataz_core::models::connection::DatabaseType, dataz_types::models::connection::DatabaseType>();
    assert_same_type::<dataz_core::types::QueryResult, dataz_types::types::QueryResult>();
    assert_same_type::<dataz_core::db::mysql::MySqlPool, dataz_drivers::db::mysql::MySqlPool>();
    assert_same_type::<
        dataz_core::db::agent_driver::AgentDriverClient,
        dataz_drivers::db::agent_driver::AgentDriverClient,
    >();
    assert_same_type::<dataz_core::schema_diff::SchemaDiffPreparation, dataz_sql::schema_diff::SchemaDiffPreparation>();
    assert_same_type::<
        dataz_core::table_structure_sql::TableStructureSqlOptions,
        dataz_sql::table_structure_sql::TableStructureSqlOptions,
    >();
    assert_same_type::<dataz_core::csv_export::CsvQuoteMode, dataz_formats::csv_export::CsvQuoteMode>();
    assert_same_type::<dataz_core::plugins::PluginManifest, dataz_plugin_runtime::plugins::PluginManifest>();
    assert_same_type::<dataz_core::ai::AiProvider, dataz_ai_provider::ai::AiProvider>();
    assert_same_type::<dataz_core::db::ssh_prompt::SshPromptRequest, dataz_platform::ssh_prompt::SshPromptRequest>();
    assert_same_type::<dataz_core::db::ssh_prompt::UserInputRequest, dataz_platform::ssh_prompt::UserInputRequest>();
}

#[test]
fn business_directories_preserve_legacy_namespaces() {
    assert_same_type::<dataz_core::storage::Storage, dataz_core::persistence::storage::Storage>();
    assert_same_type::<
        dataz_core::query_cancel::RunningTaskMetadata,
        dataz_core::query::query_cancel::RunningTaskMetadata,
    >();
}
