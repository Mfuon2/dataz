# GBase 8c driver

GBase 8c has its own connection type and JDBC agent. Maintain its configuration and metadata tests alongside the implementation in `agents/drivers/gbase8c/`.

Test a connection with a dedicated account before validating tables, views, columns, keys and indexes. Use the GBase 8c server for compatibility checks because PostgreSQL results cannot establish GBase catalog behavior.
