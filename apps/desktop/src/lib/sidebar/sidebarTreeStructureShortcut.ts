import type { DatabaseType, TreeNode } from "@/types/database";
import { isSqlServerLinkedNode } from "@/lib/database/sqlServerLinkedServers";
import { supportsTableStructureEditing } from "@/lib/database/databaseFeatureSupport";
import { getTableMetadataCapabilities } from "@/lib/table/tableMetadataCapabilities";
import { hasTableStructureDatabaseContext } from "@/lib/table/tableStructureCapabilities";

/**
 * Sidebar node types and conditions that support "Edit table structure", kept consistent
 * with the visibility rules of the "Edit table structure" context menu item.
 */
export function sidebarNodeSupportsStructureEdit(node: TreeNode, dbType?: DatabaseType): boolean {
  const editableNode = node.type === "table" || ((node.type === "column" || node.type === "index" || node.type === "constraint") && !!node.tableName);
  const constraintMetadataAvailable = node.type !== "constraint" || getTableMetadataCapabilities(dbType).constraints;
  return editableNode && constraintMetadataAvailable && !isSqlServerLinkedNode(node) && !!node.connectionId && hasTableStructureDatabaseContext(dbType, node.database, node.schema) && supportsTableStructureEditing(dbType);
}
