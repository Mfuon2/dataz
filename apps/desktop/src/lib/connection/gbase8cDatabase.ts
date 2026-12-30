/**
 * The GBase 8c agent builds the URL as `jdbc:gbase8c://{host}:{port}/{database}`; with an empty database it degrades to
 * `jdbc:gbase8c://host:port/`, and in testing the vendor driver then uses the **user name** as the database, failing with an unrelated
 * `FATAL: database "dbx" does not exist`. So "Database" is required for GBase 8c, unless the user filled in a full
 * `connection_string`: `JdbcAgentProfile.buildUrl` uses it as is when non-empty and ignores host/port/database.
 */
export function hasGbase8cConnectionDatabase(database: string | undefined, connectionString: string | undefined): boolean {
  return !!database?.trim() || !!connectionString?.trim();
}
