import type { NavigationTarget } from "@/composables/useNavigationTargets";
import type { CellValue } from "@/lib/dataGrid/cellValue";
import type { DatabaseType, ForeignKeyInfo } from "@/types/database";
import { isSchemaAware, usesDatabaseObjectTreeMode } from "@/lib/database/databaseFeatureSupport";
import { connectionUsesDatabaseObjectTreeMode, effectiveDatabaseTypeForConnection, type JdbcDialectConnection } from "@/lib/database/jdbcDialect";

export interface ForeignKeyAssociation {
  foreignKey: ForeignKeyInfo;
  columnPairs: ForeignKeyInfo[];
}

export interface ForeignKeyAssociationCell {
  foreignKey: ForeignKeyInfo;
  columnIndex: number;
  value: CellValue;
}

function foreignKeyAssociationKey(foreignKey: ForeignKeyInfo): string {
  return JSON.stringify([foreignKey.name, foreignKey.ref_schema ?? "", foreignKey.ref_table, foreignKey.on_update ?? "", foreignKey.on_delete ?? ""]);
}

/** Column name (lowercase) → foreign key association. When a column is in several associations, keep the first. */
export function buildColumnForeignKeyMap(foreignKeys: ForeignKeyInfo[]): Map<string, ForeignKeyAssociation> {
  const associations = new Map<string, ForeignKeyAssociation>();
  for (const fk of foreignKeys) {
    if (!fk.column || !fk.ref_table || !fk.ref_column) continue;
    const associationKey = foreignKeyAssociationKey(fk);
    const association = associations.get(associationKey);
    if (association) association.columnPairs.push(fk);
    else associations.set(associationKey, { foreignKey: fk, columnPairs: [fk] });
  }

  const map = new Map<string, ForeignKeyAssociation>();
  for (const association of associations.values()) {
    for (const foreignKey of association.columnPairs) {
      const columnKey = foreignKey.column.toLowerCase();
      if (!map.has(columnKey)) map.set(columnKey, association);
    }
  }
  return map;
}

/** NULL/undefined has no target record to jump to; 0, empty string and false are all valid foreign key values */
export function foreignKeyCellNavigable(value: CellValue | undefined): value is Exclude<CellValue, null> {
  return value !== null && value !== undefined;
}

export function foreignKeySourceColumnName(options: { context?: "results" | "table-data"; resultColumns: readonly string[]; sourceColumns?: readonly (string | undefined)[]; columnIndex: number }): string | undefined {
  const sourceColumn = options.sourceColumns?.[options.columnIndex] || undefined;
  if (sourceColumn || options.context === "results") return sourceColumn;
  return options.resultColumns[options.columnIndex] || undefined;
}

export interface ForeignKeyDisplaySourceColumn {
  sourceColumn?: string;
  schema?: string;
  tableName?: string;
}

/**
 * Physical source-column names used by FK navigation in query results.
 * Editable queries already carry `sourceColumns`; display-only results (keyless,
 * aliased or otherwise non-editable single-table queries) only have the
 * metadata patch's display mapping. Use that mapping when every entry belongs to
 * the current table, and keep multi-source/aliased columns safely unattributed.
 */
export function foreignKeyNavigationSourceColumns(options: {
  sourceColumns?: readonly (string | undefined)[];
  displaySourceColumns?: readonly (ForeignKeyDisplaySourceColumn | undefined)[];
  resultColumnCount: number;
  tableMeta?: { tableName?: string; schema?: string };
}): readonly (string | undefined)[] | undefined {
  if (options.sourceColumns?.length === options.resultColumnCount && options.sourceColumns.some((column) => !!column)) return options.sourceColumns;
  const tableName = options.tableMeta?.tableName?.trim().toLowerCase();
  if (!tableName) return undefined;
  const tableSchema = options.tableMeta?.schema?.trim().toLowerCase();
  const mapped = Array.from({ length: options.resultColumnCount }, (_, columnIndex) => {
    const source = options.displaySourceColumns?.[columnIndex];
    if (!source?.sourceColumn || !source.tableName || source.tableName.trim().toLowerCase() !== tableName) return undefined;
    if (tableSchema && source.schema?.trim() && source.schema.trim().toLowerCase() !== tableSchema) return undefined;
    return source.sourceColumn;
  });
  return mapped.some((column) => !!column) ? mapped : undefined;
}

export function foreignKeyAssociationCells(options: { association: ForeignKeyAssociation; context?: "results" | "table-data"; resultColumns: readonly string[]; sourceColumns?: readonly (string | undefined)[]; row: readonly (CellValue | undefined)[] }): ForeignKeyAssociationCell[] | undefined {
  const sourceColumnIndexes = new Map<string, number>();
  for (let columnIndex = 0; columnIndex < options.resultColumns.length; columnIndex += 1) {
    const sourceColumn = foreignKeySourceColumnName({
      context: options.context,
      resultColumns: options.resultColumns,
      sourceColumns: options.sourceColumns,
      columnIndex,
    });
    if (sourceColumn && !sourceColumnIndexes.has(sourceColumn.toLowerCase())) sourceColumnIndexes.set(sourceColumn.toLowerCase(), columnIndex);
  }

  const cells: ForeignKeyAssociationCell[] = [];
  for (const foreignKey of options.association.columnPairs) {
    const columnIndex = sourceColumnIndexes.get(foreignKey.column.toLowerCase());
    if (columnIndex === undefined) return undefined;
    const value = options.row[columnIndex];
    if (!foreignKeyCellNavigable(value)) return undefined;
    cells.push({ foreignKey, columnIndex, value });
  }
  return cells;
}

export function combineForeignKeyConditions(conditions: readonly (string | undefined)[]): string | undefined {
  if (conditions.length === 0 || conditions.some((condition) => !condition)) return undefined;
  if (conditions.length === 1) return conditions[0];
  return conditions.map((condition) => `(${condition})`).join(" AND ");
}

export function foreignKeyTableIdentity(options: { connectionId?: string; database?: string; catalog?: string; schema?: string; tableName?: string }): string | undefined {
  if (!options.connectionId || !options.tableName) return undefined;
  return JSON.stringify([options.connectionId, options.database ?? "", options.catalog ?? "", options.schema ?? "", options.tableName]);
}

export function foreignKeyMetadataRequestCurrent(options: { requestGeneration: number; currentGeneration: number; requestIdentity: string; currentIdentity?: string }): boolean {
  return options.requestGeneration === options.currentGeneration && options.requestIdentity === options.currentIdentity;
}

function isDatabaseTreeHierarchy(options: { connection?: JdbcDialectConnection; databaseType?: DatabaseType }): boolean {
  const type = options.connection ? (effectiveDatabaseTypeForConnection(options.connection) ?? options.databaseType) : options.databaseType;
  if (type) {
    return !isSchemaAware(type) || (options.connection ? connectionUsesDatabaseObjectTreeMode(options.connection) : usesDatabaseObjectTreeMode(type));
  }
  if (options.connection) {
    return connectionUsesDatabaseObjectTreeMode(options.connection);
  }
  return false;
}

/** Builds the navigation target for jumping to the referenced table:
 * - Database-level only (e.g. MySQL / database object tree mode): ref_schema holds the target database name; cross-database jumps switch to it and schema is cleared
 * - Schema-aware databases (e.g. PostgreSQL / SQL Server): database stays current, ref_schema holds the schema name (falls back to the current schema when missing, like the ER diagram)
 */
export function foreignKeyNavigationTarget(options: { connectionId: string; database: string; currentSchema?: string; fk: ForeignKeyInfo; whereInput?: string; connection?: JdbcDialectConnection; databaseType?: DatabaseType }): NavigationTarget {
  const isDbTree = isDatabaseTreeHierarchy(options);
  if (isDbTree) {
    const database = options.fk.ref_schema?.trim() || options.database;
    return {
      connectionId: options.connectionId,
      database,
      schema: undefined,
      tableName: options.fk.ref_table,
      columnName: options.fk.ref_column,
      whereInput: options.whereInput,
    };
  }

  const schema = options.fk.ref_schema?.trim() || options.currentSchema || undefined;
  return {
    connectionId: options.connectionId,
    database: options.database,
    schema,
    tableName: options.fk.ref_table,
    columnName: options.fk.ref_column,
    whereInput: options.whereInput,
  };
}
