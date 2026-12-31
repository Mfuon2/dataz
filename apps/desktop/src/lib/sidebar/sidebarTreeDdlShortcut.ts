import type { TreeNode } from "@/types/database";

/**
 * Sidebar node types that support "View DDL", kept consistent with the visibility
 * rules of the "View DDL" context menu item.
 */
export function sidebarNodeSupportsDdlView(node: TreeNode): boolean {
  return node.type === "table" || node.type === "view" || node.type === "materialized_view";
}
