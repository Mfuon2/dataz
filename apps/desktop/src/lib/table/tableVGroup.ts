import type { ConnectionGroup, TableNameFilter, TableVGroupLayout, TableVGroupOrderEntry, TreeNode } from "@/types/database";
import { uuid } from "@/lib/common/utils";
import { markExplicitTreeLayoutOrder } from "@/lib/app/pinnedItems";

export type { TableVGroupLayout, TableVGroupOrderEntry };

/**
 * Table virtual groups (issue #3470): a purely local, per-scope arrangement of
 * object identities into nested folders, mirroring the connection sidebar layout
 * model (`SidebarLayout`) but keyed by table name instead of connection id.
 * Layouts never touch database metadata — unknown table names are tolerated so
 * groups can reference tables outside the currently loaded sidebar page.
 */

export type TableVGroupDropPosition = "before" | "after" | "inside";

/**
 * Object container categories covered by a group scope. tables is the existing behaviour since #3470; views /
 * procedures / triggers correspond to #9446 (direction one) and #9733; the other categories complete the same
 * mechanism (one-to-one with the database-level object containers in groupDefs).
 */
export type TableVGroupObjectKind = "databases" | "tables" | "views" | "materialized_views" | "procedures" | "functions" | "triggers" | "sequences" | "events" | "synonyms" | "jobs" | "packages" | "types";

export interface TableVGroupScope {
  connectionId?: string;
  catalog?: string;
  database?: string;
  schema?: string;
  linkedServer?: string;
  /** Container category this layout belongs to; databases belong to the connection/catalog, the others to a database. Defaults to tables. */
  objectType?: TableVGroupObjectKind;
}

type TableVGroupEntry = Extract<TableVGroupOrderEntry, { type: "group" }>;

export function emptyTableVGroupLayout(): TableVGroupLayout {
  return { version: TABLE_VGROUP_LAYOUT_VERSION, groups: [], order: [] };
}

export function hasTableVGroupEntries(layout: TableVGroupLayout | null | undefined): layout is TableVGroupLayout {
  return !!layout && (layout.groups.length > 0 || layout.order.length > 0);
}

/** Vgroups stay visible unless the user explicitly hid them. */
export function tableVGroupsEnabled(layout: TableVGroupLayout | null | undefined): boolean {
  return hasTableVGroupEntries(layout) && layout.enabled !== false;
}

// Match the backend's SQL LIKE name filters, including escaped wildcards.
// Dynamic programming keeps repeated '%' patterns from causing regex backtracking.
function matchesTableNamePattern(name: string, pattern: string): boolean {
  const value = [...name.toLowerCase()];
  const tokens = [...pattern.trim().toLowerCase()];
  let previous = Array.from({ length: value.length + 1 }, () => false);
  previous[0] = true;
  for (let index = 0; index < tokens.length; index++) {
    let token = tokens[index]!;
    const escaped = token === "\\";
    if (escaped) token = tokens[++index] ?? "\\";
    const current = Array.from({ length: value.length + 1 }, () => false);
    if (!escaped && token === "%") current[0] = previous[0]!;
    for (let offset = 1; offset <= value.length; offset++) {
      current[offset] = !escaped && token === "%" ? previous[offset]! || current[offset - 1]! : previous[offset - 1]! && ((!escaped && token === "_") || value[offset - 1] === token);
    }
    previous = current;
  }
  return previous[value.length]!;
}

export function matchesTableNameFilter(name: string, filter?: TableNameFilter): boolean {
  const include = filter?.includePatterns.filter((pattern) => pattern.trim()) ?? [];
  const exclude = filter?.excludePatterns.filter((pattern) => pattern.trim()) ?? [];
  return (!include.length || include.some((pattern) => matchesTableNamePattern(name, pattern))) && !exclude.some((pattern) => matchesTableNamePattern(name, pattern));
}

/** Only real group members need supplementary metadata, never ungrouped order entries. */
export function missingTableVGroupMemberNames(layout: TableVGroupLayout | null | undefined, loadedNames: ReadonlySet<string>, filter?: TableNameFilter): string[] {
  if (!layout || !tableVGroupsEnabled(layout)) return [];
  const names = new Set<string>();
  const visit = (entries: TableVGroupOrderEntry[], inGroup: boolean) => {
    for (const entry of entries) {
      if (entry.type === "group") {
        visit(entry.children ?? [], true);
      } else if (inGroup && (!entry.rowType || entry.rowType === "table") && !loadedNames.has(entry.name)) {
        if (!matchesTableNameFilter(entry.name, filter)) continue;
        names.add(entry.name);
      }
    }
  };
  visit(layout.order, false);
  return [...names];
}

export function tableVGroupScopeKey(scope: TableVGroupScope): string | null {
  if (!scope.connectionId) return null;
  // A separate namespace: database folders belong to a connection/catalog, not a database.
  if (scope.objectType === "databases") return [scope.connectionId, "database-vgroups", scope.linkedServer ?? "", scope.catalog ?? ""].join("\u0000");
  if (!scope.database) return null;
  const parts = [scope.connectionId, scope.linkedServer ?? "", scope.catalog ?? "", scope.database, scope.schema ?? ""];
  // Only non-table containers append a category segment: table group keys stay byte-identical to historical persisted data, with no migration.
  if (scope.objectType && scope.objectType !== "tables") parts.push(scope.objectType);
  return parts.join("\u0000");
}

const TABLE_VGROUP_NODE_ID_PREFIX = "table-vgroup:";

const TABLE_VGROUP_LAYOUT_VERSION = 1;

export function tableVGroupNodeId(groupId: string): string {
  return `${TABLE_VGROUP_NODE_ID_PREFIX}${groupId}`;
}

export function tableVGroupIdFromNodeId(nodeId: string): string | null {
  return nodeId.startsWith(TABLE_VGROUP_NODE_ID_PREFIX) ? nodeId.slice(TABLE_VGROUP_NODE_ID_PREFIX.length) : null;
}

/**
 * Container row holding groupable rows → group category. group-triggers is dual-use: the database-level trigger list and
 * the table-structure subgroup share the same type; table children carry tableName and don't count as database-level group containers.
 */
export function tableVGroupKindOfContainerNode(node: Pick<TreeNode, "type" | "tableName">): TableVGroupObjectKind | null {
  switch (node.type) {
    case "database":
    case "schema":
    case "linked-server-schema":
    case "group-tables":
      return "tables";
    case "group-views":
      return "views";
    case "group-materialized-views":
      return "materialized_views";
    case "group-procedures":
      return "procedures";
    case "group-functions":
    case "group-internal-functions":
    case "group-udf-functions":
      return "functions";
    case "group-triggers":
      // Dual-use type: shared by the database-level trigger list and the table-structure subgroup; table children carry tableName.
      return node.tableName ? null : "triggers";
    case "group-sequences":
      return "sequences";
    case "group-events":
      return "events";
    case "group-synonyms":
      return "synonyms";
    case "group-jobs":
      return "jobs";
    case "group-packages":
    // Bodies live in their own sidebar group but share the packages virtual
    // group: a v-group key must be unique per package name, and bodies pair
    // with their spec by name.
    case "group-package-bodies":
      return "packages";
    case "group-types":
      return "types";
    default:
      return null;
  }
}

/** Groupable row types per container category; member identity is still the row label within the container. */
const TABLE_VGROUP_KIND_ROW_TYPES: Record<TableVGroupObjectKind, Record<string, true>> = {
  databases: { database: true, "redis-db": true, "mongo-db": true, "vector-database": true },
  tables: { table: true },
  views: { view: true },
  materialized_views: { materialized_view: true },
  procedures: { procedure: true },
  functions: { function: true },
  triggers: { trigger: true },
  sequences: { sequence: true },
  events: { event: true },
  synonyms: { synonym: true },
  jobs: { job: true },
  // packages/types spec and body rows share a name (label keys member identity), so grouping always merges them into
  // a single member entry. Known limitation: same-named twin rows can't be assigned to different groups.
  packages: { package: true, "package-body": true },
  types: { type: true, "type-body": true },
};

/** Whether a row type can be grouped into some container category (quick filter for drag sources, move menus, etc.). */
export function isTableVGroupGroupableRowType(type: TreeNode["type"]): boolean {
  switch (type) {
    case "table":
    case "view":
    case "materialized_view":
    case "procedure":
    case "function":
    case "trigger":
    case "sequence":
    case "event":
    case "synonym":
    case "job":
    case "package":
    case "package-body":
    case "type":
    case "type-body":
      return true;
    default:
      return false;
  }
}

/** Row identity fields are the scope fields; group nodes and every container carry these five directly. */
function tableVGroupScopeFieldsOf(node: TreeNode): TableVGroupScope {
  return { connectionId: node.connectionId, catalog: node.catalog, database: node.database, schema: node.schema, linkedServer: node.linkedServer };
}

/** Mount point of the group projection, and the drop target for "Remove from group". */
export function isTableVGroupContainerNode(node: TreeNode): boolean {
  return tableVGroupKindOfContainerNode(node) !== null;
}

/**
 * Selection semantics for "move to group", mirroring the connection tree: when
 * several rows are selected and the right-clicked row is part of that
 * selection, the whole selection moves; anything outside the right-clicked
 * row's connection+database+type scope is ignored. Otherwise only the clicked
 * row.
 */
export function selectedTableVGroupMoveTargets(currentNode: TreeNode, selectedNodes: readonly TreeNode[]): TreeNode[] {
  if (!isTableVGroupGroupableRowType(currentNode.type) || !currentNode.connectionId) return isTableVGroupGroupableRowType(currentNode.type) ? [currentNode] : [];
  const inScope = (node: TreeNode) => node.type === currentNode.type && node.connectionId === currentNode.connectionId && (node.database ?? "") === (currentNode.database ?? "") && (node.schema ?? "") === (currentNode.schema ?? "");
  const selectedContainsCurrent = selectedNodes.some((node) => node.id === currentNode.id);
  if (selectedNodes.length > 1 && selectedContainsCurrent && selectedNodes.every(inScope)) return [...selectedNodes];
  return [currentNode];
}

function entryChildren(entry: TableVGroupEntry): TableVGroupOrderEntry[] {
  return entry.children ?? [];
}

function cloneEntries(entries: TableVGroupOrderEntry[]): TableVGroupOrderEntry[] {
  return entries.map((entry) => (entry.type === "group" ? { type: "group", id: entry.id, children: cloneEntries(entryChildren(entry)) } : { ...entry }));
}

function findGroupEntry(entries: TableVGroupOrderEntry[], groupId: string): TableVGroupEntry | null {
  for (const entry of entries) {
    if (entry.type !== "group") continue;
    if (entry.id === groupId) return entry;
    const found = findGroupEntry(entryChildren(entry), groupId);
    if (found) return found;
  }
  return null;
}

function containsGroup(entry: TableVGroupOrderEntry, groupId: string): boolean {
  if (entry.type !== "group") return false;
  if (entry.id === groupId) return true;
  return entryChildren(entry).some((child) => containsGroup(child, groupId));
}

/** Match a member entry against (name, row type): with rowType given, old untyped entries (historical data) also match. */
function matchesTableEntry(entry: TableVGroupOrderEntry, name: string, rowType?: string): boolean {
  return entry.type === "table" && entry.name === name && (!rowType || !entry.rowType || entry.rowType === rowType);
}

function removeTableFromEntries(entries: TableVGroupOrderEntry[], tableName: string, rowType?: string): TableVGroupOrderEntry[] {
  return entries.filter((entry) => !matchesTableEntry(entry, tableName, rowType)).map((entry) => (entry.type === "group" ? { type: "group" as const, id: entry.id, children: removeTableFromEntries(entryChildren(entry), tableName, rowType) } : entry));
}

function expandGroup(layout: TableVGroupLayout, groupId: string): TableVGroupLayout {
  return {
    ...layout,
    groups: layout.groups.map((group) => (group.id === groupId ? { ...group, collapsed: false } : group)),
  };
}

export function moveTableToVGroup(layout: TableVGroupLayout, tableName: string, targetGroupId: string | null, rowType?: string): TableVGroupLayout {
  if (!hasTableVGroupEntries(layout)) return layout;
  const order = removeTableFromEntries(cloneEntries(layout.order), tableName, rowType);
  const entry: TableVGroupOrderEntry = { type: "table", name: tableName, ...(rowType ? { rowType } : {}) };

  if (targetGroupId) {
    const group = findGroupEntry(order, targetGroupId);
    if (group) {
      group.children = [...(group.children ?? []), entry];
      return { ...expandGroup(layout, targetGroupId), order };
    }
  }

  order.push(entry);
  return { ...layout, order };
}

export interface DatabaseVGroupPlacement {
  target: TreeNode;
  position: TableVGroupDropPosition;
}

/** Insert a real database relative to the indicated row, retaining hidden members. */
export function moveDatabaseVGroupMember(layout: TableVGroupLayout, source: TreeNode, { target, position }: DatabaseVGroupPlacement, children: readonly TreeNode[]): TableVGroupLayout {
  if (!tableVGroupsEnabled(layout) || !isDatabaseVGroupMember(source) || source.id === target.id || source.connectionId !== target.connectionId) return layout;
  const members = databaseVGroupMembers(children);
  if (!members.some((node) => node.id === source.id && node.type === source.type && node.database === source.database)) return layout;
  const isGroup = target.type === "table-vgroup" && target.vgroupKind === "databases";
  const isContainer = isDatabaseVGroupContainer(target);
  if (!isGroup && !isContainer && (!isDatabaseVGroupMember(target) || !members.some((node) => node.id === target.id && node.type === target.type && node.database === target.database))) return layout;

  // Unassigned rows are implicit in legacy layouts. Materialize their current
  // order before moving, so a drop next to one has a stable persisted anchor.
  const order = cloneEntries(layout.order);
  const exact = new Set<string>();
  const untyped = new Set<string>();
  const collect = (entries: TableVGroupOrderEntry[]) => {
    for (const entry of entries) {
      if (entry.type === "group") collect(entry.children ?? []);
      else if (entry.rowType) exact.add(`${entry.rowType}\u0000${entry.name}`);
      else untyped.add(entry.name);
    }
  };
  collect(order);
  for (const member of members) {
    const key = `${member.type}\u0000${member.database}`;
    if (exact.has(key) || untyped.has(member.database!)) continue;
    order.push({ type: "table", name: member.database!, rowType: member.type });
    exact.add(key);
  }
  const nextOrder = removeTableFromEntries(order, source.database!, source.type);
  const entry: TableVGroupOrderEntry = { type: "table", name: source.database!, rowType: source.type };
  if (isContainer) {
    // The header's bottom line is the first layout slot under the connection/catalog.
    nextOrder.unshift(entry);
    return { ...layout, order: nextOrder };
  }
  const locate = (entries: TableVGroupOrderEntry[]): { entries: TableVGroupOrderEntry[]; index: number } | null => {
    for (let index = 0; index < entries.length; index++) {
      const candidate = entries[index]!;
      if (isGroup ? candidate.type === "group" && candidate.id === target.vgroupId : matchesTableEntry(candidate, target.database!, target.type)) return { entries, index };
      if (candidate.type === "group") {
        const found = locate(candidate.children ?? []);
        if (found) return found;
      }
    }
    return null;
  };
  const location = locate(nextOrder);
  if (!location) return layout;
  const anchor = location.entries[location.index]!;
  if (position === "inside" && anchor.type === "group") {
    anchor.children = [...(anchor.children ?? []), entry];
    return { ...expandGroup(layout, anchor.id), order: nextOrder };
  }
  if (position === "inside") return layout;
  location.entries.splice(location.index + (position === "after" ? 1 : 0), 0, entry);
  return { ...layout, order: nextOrder };
}

export function reorderTableVGroupEntry(layout: TableVGroupLayout, draggedEntryId: string, targetEntryId: string, position: TableVGroupDropPosition): TableVGroupLayout {
  if (!hasTableVGroupEntries(layout) || draggedEntryId === targetEntryId) return layout;

  const entryId = (entry: TableVGroupOrderEntry): string => (entry.type === "group" ? entry.id : entry.name);
  const removeEntry = (entries: TableVGroupOrderEntry[]): TableVGroupOrderEntry | null => {
    for (let i = 0; i < entries.length; i++) {
      if (entryId(entries[i]!) === draggedEntryId) return entries.splice(i, 1)[0]!;
      const entry = entries[i]!;
      if (entry.type === "group") {
        const removed = removeEntry(entryChildren(entry));
        if (removed) return removed;
      }
    }
    return null;
  };

  const order = cloneEntries(layout.order);
  const dragged = removeEntry(order);
  if (!dragged) return layout;

  if (dragged.type === "group" && containsGroup(dragged, targetEntryId)) return layout;

  if (position === "inside") {
    const targetGroup = findGroupEntry(order, targetEntryId);
    if (targetGroup) {
      targetGroup.children = [...(targetGroup.children ?? []), dragged];
      return { ...layout, order };
    }
  }

  const insertNear = (entries: TableVGroupOrderEntry[]): boolean => {
    for (let i = 0; i < entries.length; i++) {
      if (entryId(entries[i]!) === targetEntryId) {
        entries.splice(position === "after" ? i + 1 : i, 0, dragged);
        return true;
      }
      const entry = entries[i]!;
      if (entry.type === "group" && insertNear(entryChildren(entry))) return true;
    }
    return false;
  };

  if (!insertNear(order)) order.push(dragged);
  return { ...layout, order };
}

export function createTableVGroup(layout: TableVGroupLayout, name: string, parentGroupId?: string | null): { layout: TableVGroupLayout; groupId: string } {
  const groupId = uuid();
  const group: ConnectionGroup = { id: groupId, name, collapsed: false };
  const order = cloneEntries(layout.order);
  const entry: TableVGroupOrderEntry = { type: "group", id: groupId, children: [] };

  let parentFound = false;
  if (parentGroupId) {
    const parent = findGroupEntry(order, parentGroupId);
    if (parent) {
      parent.children = [...(parent.children ?? []), entry];
      parentFound = true;
    } else {
      order.push(entry);
    }
  } else {
    order.push(entry);
  }

  return {
    groupId,
    layout: {
      enabled: true,
      version: layout.version,
      groups: [...layout.groups, group].map((current) => (parentFound && current.id === parentGroupId ? { ...current, collapsed: false } : current)),
      order,
    },
  };
}

export function renameTableVGroup(layout: TableVGroupLayout, groupId: string, name: string): TableVGroupLayout {
  return {
    ...layout,
    groups: layout.groups.map((group) => (group.id === groupId ? { ...group, name } : group)),
  };
}

/** Deleting groups keeps their tables: members flatten back into the parent level. */
export function deleteTableVGroups(layout: TableVGroupLayout, groupIds: Iterable<string>): TableVGroupLayout {
  if (!hasTableVGroupEntries(layout)) return layout;
  const targets = new Set(groupIds);
  if (!targets.size) return layout;

  const removedGroupIds = new Set<string>();
  const flattenDeletedGroup = (entry: TableVGroupEntry): TableVGroupOrderEntry[] => {
    removedGroupIds.add(entry.id);
    return entryChildren(entry).flatMap((child): TableVGroupOrderEntry[] => {
      if (child.type === "table") return [{ ...child }];
      return flattenDeletedGroup(child);
    });
  };
  const removeGroups = (entries: TableVGroupOrderEntry[]): TableVGroupOrderEntry[] =>
    entries.flatMap((entry): TableVGroupOrderEntry[] => {
      if (entry.type === "table") return [{ ...entry }];
      if (targets.has(entry.id)) return flattenDeletedGroup(entry);
      const children = removeGroups(entryChildren(entry));
      return [{ type: "group", id: entry.id, children }];
    });

  const order = removeGroups(layout.order);
  if (!removedGroupIds.size) return layout;
  return { enabled: layout.enabled, version: layout.version, groups: layout.groups.filter((group) => !removedGroupIds.has(group.id)), order };
}

export function toggleTableVGroupCollapsed(layout: TableVGroupLayout, groupId: string): TableVGroupLayout {
  const targetGroup = layout.groups.find((group) => group.id === groupId);
  const willCollapse = targetGroup ? !targetGroup.collapsed : false;
  if (!willCollapse) {
    return {
      ...layout,
      groups: layout.groups.map((group) => (group.id === groupId ? { ...group, collapsed: false } : group)),
    };
  }

  const groupEntry = findGroupEntry(layout.order, groupId);
  const descendantGroupIds = new Set<string>();
  const collectDescendants = (entry: TableVGroupEntry) => {
    for (const child of entryChildren(entry)) {
      if (child.type === "group") {
        descendantGroupIds.add(child.id);
        collectDescendants(child);
      }
    }
  };
  if (groupEntry && groupEntry.type === "group") collectDescendants(groupEntry);

  return {
    ...layout,
    groups: layout.groups.map((group) => (group.id === groupId || descendantGroupIds.has(group.id) ? { ...group, collapsed: true } : group)),
  };
}

export function setTableVGroupsEnabled(layout: TableVGroupLayout, enabled: boolean): TableVGroupLayout {
  return { ...layout, enabled };
}

export interface TableVGroupDestinationRow {
  id: string;
  name: string;
  path: string[];
}

/** Build selectable vgroup destinations in the same tree order as the sidebar. */
export function tableVGroupDestinationRows(layout: TableVGroupLayout | null | undefined): TableVGroupDestinationRow[] {
  if (!hasTableVGroupEntries(layout)) return [];
  const rows: TableVGroupDestinationRow[] = [];
  const walk = (entries: TableVGroupOrderEntry[], path: string[]) => {
    for (const entry of entries) {
      if (entry.type !== "group") continue;
      const name = layout.groups.find((group) => group.id === entry.id)?.name ?? entry.id;
      const nextPath = [...path, name];
      rows.push({ id: entry.id, name, path: nextPath });
      walk(entryChildren(entry), nextPath);
    }
  };
  walk(layout.order, []);
  return rows;
}

/** Stable root-to-leaf group-id path containing the table, empty when ungrouped. */
export function tableVGroupPathForTable(layout: TableVGroupLayout | null | undefined, tableName: string, rowType?: string): string[] {
  if (!hasTableVGroupEntries(layout)) return [];
  const walk = (entries: TableVGroupOrderEntry[], path: string[]): string[] | null => {
    for (const entry of entries) {
      if (matchesTableEntry(entry, tableName, rowType)) return path;
      if (entry.type !== "group") continue;
      const found = walk(entryChildren(entry), [...path, entry.id]);
      if (found) return found;
    }
    return null;
  };
  return walk(layout.order, []) ?? [];
}

// ---------------------------------------------------------------------------
// Display projection
// ---------------------------------------------------------------------------

interface TableVGroupFlatRow {
  node: TreeNode;
  flatIndex: number;
}

/** Dual-index member row lookup: exact rowType key O(1); without rowType (historical entries and tables) the first-row-by-name index O(1). */
interface TableVGroupRowLookup {
  byKey: Map<string, TableVGroupFlatRow>;
  byLabel: Map<string, TableVGroupFlatRow>;
}

function findRowIn(lookup: TableVGroupRowLookup, name: string, rowType?: string): TableVGroupFlatRow | undefined {
  if (rowType) return lookup.byKey.get(`${rowType}\u0000${name}`);
  return lookup.byLabel.get(name);
}

const tableRowKey = (type: string, label: string): string => `${type}\u0000${label}`;

/** Display labels (Redis counts/aliases and Spanner short names) are not identities. */
export function vgroupMemberName(node: TreeNode, kind?: TableVGroupObjectKind): string {
  return kind === "databases" ? (node.database ?? "") : node.label;
}

export function isDatabaseVGroupMember(node: TreeNode): boolean {
  return !!TABLE_VGROUP_KIND_ROW_TYPES.databases[node.type] && typeof node.database === "string" && node.database.length > 0;
}

export function isDatabaseVGroupContainer(node: TreeNode): boolean {
  return node.type === "connection" || node.type === "doris-catalog";
}

/** Only cross virtual folders; never mistake a database's descendants for siblings. */
export function databaseVGroupMembers(children: readonly TreeNode[]): TreeNode[] {
  return children.flatMap((node) => (node.type === "table-vgroup" && node.vgroupKind === "databases" ? databaseVGroupMembers(node.children ?? []) : isDatabaseVGroupMember(node) ? [node] : []));
}

export function resolveDatabaseVGroupScope(nodes: TreeNode[], node: TreeNode, layouts: Readonly<Record<string, TableVGroupLayout>> = {}): TableVGroupScope | null {
  if (!node.connectionId) return null;
  if (node.type === "table-vgroup" && node.vgroupKind === "databases") {
    return { connectionId: node.connectionId, catalog: node.catalog, linkedServer: node.linkedServer, objectType: "databases" };
  }
  if (isDatabaseVGroupContainer(node)) {
    const scope: TableVGroupScope = { connectionId: node.connectionId, catalog: node.type === "doris-catalog" ? node.catalog : undefined, objectType: "databases" };
    const savedLayout = layouts[tableVGroupScopeKey(scope)!];
    if (!hasTableVGroupEntries(savedLayout) && !databaseVGroupMembers(node.children ?? []).length && !(node.children ?? []).some((child) => child.type === "table-vgroup" && child.vgroupKind === "databases")) return null;
    return scope;
  }
  if (!isDatabaseVGroupMember(node) || node.linkedServer) return null;
  // Internal Doris catalogs deliberately omit catalog from their database rows.
  // Resolve ownership from the tree before falling back for detached menu rows.
  const findOwner = (items: TreeNode[]): TreeNode | null => {
    for (const item of items) {
      if (isDatabaseVGroupContainer(item) && item.connectionId === node.connectionId && databaseVGroupMembers(item.children ?? []).some((member) => member.id === node.id)) return item;
      const found = item.children ? findOwner(item.children) : null;
      if (found) return found;
    }
    return null;
  };
  const owner = findOwner(nodes);
  const scope: TableVGroupScope = { connectionId: node.connectionId, catalog: owner?.type === "doris-catalog" ? owner.catalog : node.catalog, objectType: "databases" };
  return findDatabaseVGroupContainer(nodes, scope) ? scope : null;
}

export function findDatabaseVGroupContainer(nodes: TreeNode[], scope: TableVGroupScope): TreeNode | null {
  for (const node of nodes) {
    if (node.connectionId === scope.connectionId && isDatabaseVGroupContainer(node) && (scope.catalog ? node.type === "doris-catalog" && node.catalog === scope.catalog : node.type === "connection")) return node;
    if (node.children) {
      const found = findDatabaseVGroupContainer(node.children, scope);
      if (found) return found;
    }
  }
  return null;
}

function buildVGroupChildNodes(entries: TableVGroupOrderEntry[], layout: TableVGroupLayout, lookup: TableVGroupRowLookup, scope: TableVGroupScope): TreeNode[] {
  const nodes: TreeNode[] = [];
  for (const entry of entries) {
    if (entry.type === "table") {
      const row = findRowIn(lookup, entry.name, entry.rowType);
      if (row) nodes.push(row.node);
      continue;
    }
    const group = layout.groups.find((candidate) => candidate.id === entry.id);
    if (!group) continue;
    nodes.push({
      id: tableVGroupNodeId(entry.id),
      label: group.name,
      type: "table-vgroup",
      connectionId: scope.connectionId,
      catalog: scope.catalog,
      database: scope.database,
      schema: scope.schema,
      linkedServer: scope.linkedServer,
      vgroupId: entry.id,
      vgroupKind: scope.objectType ?? "tables",
      isExpanded: !group.collapsed,
      children: buildVGroupChildNodes(entryChildren(entry), layout, lookup, scope),
    });
  }
  return scope.objectType === "databases" ? markExplicitTreeLayoutOrder(nodes, true) : nodes;
}

/**
 * Build the root-level projected nodes. Virtual groups always float to the top
 * of the container in layout order (matching Navicat's table groups), followed
 * by ungrouped rows and non-member rows at their original flat positions.
 */
function buildVGroupRootNodes(entries: TableVGroupOrderEntry[], layout: TableVGroupLayout, lookup: TableVGroupRowLookup, scope: TableVGroupScope): Array<{ node: TreeNode; sortIndex: number }> {
  const out: Array<{ node: TreeNode; sortIndex: number }> = [];
  let groupSeq = 0;
  for (const entry of entries) {
    if (entry.type === "table") {
      const row = findRowIn(lookup, entry.name, entry.rowType);
      if (row) out.push({ node: row.node, sortIndex: row.flatIndex });
      continue;
    }
    const group = layout.groups.find((candidate) => candidate.id === entry.id);
    if (!group) continue;
    out.push({
      node: {
        id: tableVGroupNodeId(entry.id),
        label: group.name,
        type: "table-vgroup",
        connectionId: scope.connectionId,
        catalog: scope.catalog,
        database: scope.database,
        schema: scope.schema,
        linkedServer: scope.linkedServer,
        vgroupId: entry.id,
        vgroupKind: scope.objectType ?? "tables",
        isExpanded: !group.collapsed,
        children: buildVGroupChildNodes(entryChildren(entry), layout, lookup, scope),
      },
      // -1e6 keeps every group above flat rows while preserving layout order among groups.
      sortIndex: -1_000_000 + groupSeq++,
    });
  }
  return out;
}

/**
 * Rearrange loaded container rows under their virtual groups. Pure
 * display-level transform over an already-loaded child list: row node objects
 * are re-parented by reference so per-node state (isExpanded / isLoading /
 * loaded children) survives projection. Members missing from the loaded page
 * simply stay absent (sidebar pagination); stale names are skipped.
 */
export function applyTableVGroupsToChildren(children: TreeNode[], layout: TableVGroupLayout | null | undefined, scope: TableVGroupScope): TreeNode[] {
  if (!layout || !tableVGroupsEnabled(layout) || (!children.length && !layout.groups.length)) {
    if (scope.objectType === "databases") {
      const flat = stripTableVGroupsFromChildren(children);
      return markExplicitTreeLayoutOrder(flat, false);
    }
    return children;
  }
  // Idempotence: merge/refresh flows re-feed already-projected children back
  // into setChildren, so always strip existing group containers first —
  // otherwise stale group copies survive alongside the freshly built ones.
  const activeLayout = layout;
  const flatChildren = stripTableVGroupsFromChildren(children);

  // scope.objectType decides which rows take part in grouping; defaulting to tables keeps the existing table grouping behaviour.
  const rowTypes = TABLE_VGROUP_KIND_ROW_TYPES[scope.objectType ?? "tables"];
  const rows: TableVGroupRowLookup = { byKey: new Map(), byLabel: new Map() };
  const passthrough: Array<{ node: TreeNode; sortIndex: number }> = [];
  for (let i = 0; i < flatChildren.length; i++) {
    const node = flatChildren[i]!;
    // Keyed by (row type, name): package spec/body twin rows can be separate members; a first-row-by-name alias lets historical entries match by name.
    const memberName = vgroupMemberName(node, scope.objectType);
    if (rowTypes[node.type] && memberName && !rows.byKey.has(tableRowKey(node.type, memberName))) {
      rows.byKey.set(tableRowKey(node.type, memberName), { node, flatIndex: i });
      if (!rows.byLabel.has(memberName)) rows.byLabel.set(memberName, { node, flatIndex: i });
    } else passthrough.push({ node, sortIndex: i });
  }
  if (!rows.byKey.size && !activeLayout.groups.length) return flatChildren;

  if (scope.objectType === "databases") {
    // Unlike table folders, databases can be inserted between root folders.
    // Keep metadata nodes by reference and overlay only their sibling order.
    const ordered = buildVGroupChildNodes(activeLayout.order, activeLayout, rows, scope);
    const consumed = new Set(databaseVGroupMembers(ordered));
    for (const row of rows.byKey.values()) if (!consumed.has(row.node)) ordered.push(row.node);
    const projected: TreeNode[] = [];
    let inserted = false;
    for (const node of flatChildren) {
      if (isDatabaseVGroupMember(node)) {
        if (!inserted) projected.push(...ordered);
        inserted = true;
      } else projected.push(node);
    }
    if (!inserted) projected.unshift(...ordered);
    return markExplicitTreeLayoutOrder(projected, true);
  }

  const rootBuilt = buildVGroupRootNodes(activeLayout.order, activeLayout, rows, scope);
  // Rows the layout does not reference stay ungrouped at their original slot.
  const consumed = new Set<TreeNode>();
  const consume = (nodes: TreeNode[]) => {
    for (const node of nodes) {
      if (rowTypes[node.type]) consumed.add(node);
      else consume(node.children ?? []);
    }
  };
  consume(rootBuilt.map((item) => item.node));
  for (const row of rows.byKey.values()) {
    if (!consumed.has(row.node)) passthrough.push({ node: row.node, sortIndex: row.flatIndex });
  }

  const merged = [...rootBuilt, ...passthrough];
  merged.sort((a, b) => a.sortIndex - b.sortIndex);
  return merged.map((item) => item.node);
}

/**
 * Inverse of the projection: flatten vgroup containers back into a plain
 * table list so a scope can be re-projected from a mutated layout without a
 * metadata reload. Table node objects keep their identity.
 */
export function stripTableVGroupsFromChildren(children: TreeNode[]): TreeNode[] {
  if (!children.some((node) => node.type === "table-vgroup")) return children;
  const result: TreeNode[] = [];
  const walk = (nodes: TreeNode[]) => {
    for (const node of nodes) {
      if (node.type === "table-vgroup") {
        walk(node.children ?? []);
        continue;
      }
      result.push(node);
    }
  };
  walk(children);
  return result;
}

/**
 * Find the live tree node whose children this scope's layout projects. Rows
 * and their container do not always carry identical optional identity fields
 * (a simple-display database node has no schema while its rows do), so
 * optional parts tolerate a missing value on either side; when several
 * containers match, the one that actually holds member rows wins. A member
 * type narrows candidates to containers of a matching kind, and so does a
 * non-tables scope.objectType — without that, reprojection triggered by, say,
 * a functions-layout change could fall back onto the database container and
 * strip the tables grouping out of it.
 */
export function findTableVGroupContainerNode(nodes: TreeNode[], scope: TableVGroupScope, memberLabel?: string, memberType?: string): TreeNode | null {
  if (scope.objectType === "databases") return findDatabaseVGroupContainer(nodes, scope);
  const matchesOptional = (nodeValue: string | undefined, scopeValue: string | undefined) => nodeValue === scopeValue || !nodeValue || !scopeValue;
  // Target category: memberType (row resolution) narrows by member type; scope.objectType (re-projection) narrows by
  // category; the tables scope (default) must also narrow to tables, otherwise other categories' containers join the
  // candidate pool and memberless tables writes (create/rename/collapse groups, etc.) may be misrouted and wipe their group projection.
  const scopeKind = scope.objectType && scope.objectType !== "tables" ? scope.objectType : null;
  const expectedKind = scopeKind ?? (memberType ? null : "tables");
  const memberRowTypes = memberType ? { [memberType]: true as const } : TABLE_VGROUP_KIND_ROW_TYPES[scope.objectType ?? "tables"];
  const candidates: TreeNode[] = [];
  const walk = (list: TreeNode[]) => {
    for (const node of list) {
      const kind = tableVGroupKindOfContainerNode(node);
      const kindMatches = expectedKind ? kind === expectedKind : kind !== null && TABLE_VGROUP_KIND_ROW_TYPES[kind][memberType!];
      if (
        kindMatches &&
        isTableVGroupContainerNode(node) &&
        node.connectionId === scope.connectionId &&
        (node.database ?? "") === (scope.database ?? "") &&
        matchesOptional(node.catalog, scope.catalog) &&
        matchesOptional(node.schema, scope.schema) &&
        matchesOptional(node.linkedServer, scope.linkedServer)
      ) {
        candidates.push(node);
      }
      if (node.children) walk(node.children);
    }
  };
  walk(nodes);
  if (!candidates.length) return null;

  // Table container priority: if group-tables exists in the same scope (expanded or collapsed), never fall back to
  // mounting groups on the generic database/schema container (issue #13030); and a database/schema node that already
  // contains a group-tables child is in grouped display mode and is never the direct mount point for table rows.
  const hasSpecificTableContainer = candidates.some((node) => node.type === "group-tables");
  const validCandidates = candidates.filter((node) => {
    if (hasSpecificTableContainer && (node.type === "database" || node.type === "schema" || node.type === "linked-server-schema")) {
      return false;
    }
    if ((node.children ?? []).some((child) => child.type === "group-tables")) {
      return false;
    }
    return true;
  });
  const candidatePool = validCandidates.length > 0 ? validCandidates : candidates;

  if (memberLabel) {
    const holder = candidatePool.find((node) => (node.children ?? []).some((child) => memberRowTypes[child.type] && child.label === memberLabel));
    if (holder) return holder;
  }
  return candidatePool.find((node) => (node.children ?? []).some((child) => memberRowTypes[child.type] || child.type === "table-vgroup")) ?? candidatePool[0]!;
}

/**
 * Validate and repair a layout loaded from persistence: malformed JSON
 * structures, unknown group references, and duplicate ids are dropped instead
 * of poisoning the sidebar. Normalized layouts carry the current version.
 */
export function normalizeTableVGroupLayout(value: unknown): TableVGroupLayout {
  const layout = emptyTableVGroupLayout();
  if (!value || typeof value !== "object") return layout;
  const raw = value as Partial<TableVGroupLayout>;
  if (!Array.isArray(raw.groups) || !Array.isArray(raw.order)) return layout;

  const seenGroupIds = new Set<string>();
  const groups: ConnectionGroup[] = [];
  for (const group of raw.groups) {
    if (!group || typeof group !== "object") continue;
    const candidate = group as Partial<ConnectionGroup>;
    if (typeof candidate.id !== "string" || !candidate.id || typeof candidate.name !== "string" || !candidate.name) continue;
    if (seenGroupIds.has(candidate.id)) continue;
    seenGroupIds.add(candidate.id);
    groups.push({ id: candidate.id, name: candidate.name, collapsed: candidate.collapsed === true });
  }

  const validGroupIds = new Set(groups.map((group) => group.id));
  const normalizeEntries = (entries: unknown): TableVGroupOrderEntry[] => {
    const out: TableVGroupOrderEntry[] = [];
    if (!Array.isArray(entries)) return out;
    // Duplicate member entries or group references at the same level would project duplicate nodes (rendering keys by id),
    // so corrupted persisted data must be normalized here. The dedup key includes the row type: package spec/body
    // twin rows legitimately coexist and are not duplicates.
    const seenTableNames = new Set<string>();
    const seenGroupEntries = new Set<string>();
    for (const entry of entries) {
      if (!entry || typeof entry !== "object") continue;
      const candidate = entry as Partial<TableVGroupOrderEntry>;
      if (candidate.type === "table") {
        const rowType = typeof candidate.rowType === "string" ? candidate.rowType : undefined;
        const dedupeKey = `${rowType ?? ""}\u0000${candidate.name}`;
        if (typeof candidate.name !== "string" || !candidate.name || seenTableNames.has(dedupeKey)) continue;
        seenTableNames.add(dedupeKey);
        out.push({ type: "table", name: candidate.name, ...(rowType ? { rowType } : {}) });
      } else if (candidate.type === "group" && typeof candidate.id === "string" && candidate.id && validGroupIds.has(candidate.id) && !seenGroupEntries.has(candidate.id)) {
        seenGroupEntries.add(candidate.id);
        out.push({ type: "group", id: candidate.id, children: normalizeEntries(entryChildren(candidate as TableVGroupEntry)) });
      }
    }
    return out;
  };
  const order = normalizeEntries(raw.order);

  return {
    version: TABLE_VGROUP_LAYOUT_VERSION,
    groups,
    order,
    enabled: raw.enabled !== false,
  };
}

function isTableVGroupDisplayNode(type: TreeNode["type"] | undefined): boolean {
  return type === "table-vgroup" || (typeof type === "string" && type.startsWith("group-"));
}

/**
 * Object group nodes (group-tables / group-views…) and projected group rows are display-layer nodes under a host
 * container, and their database/schema fields are filled with query semantics (sqlite also puts main into schema).
 * Using them directly would make different display modes and entry points resolve different scope_keys and split
 * one set of table groups in two. So group identity always walks up to a database/schema-style host container.
 */
function findTableVGroupHostContainer(nodes: TreeNode[], node: TreeNode): TreeNode | null {
  const walk = (list: TreeNode[], ancestors: TreeNode[]): TreeNode | null => {
    for (const item of list) {
      if (item === node || item.id === node.id) {
        for (let i = ancestors.length - 1; i >= 0; i--) {
          const ancestor = ancestors[i]!;
          if (isTableVGroupContainerNode(ancestor) && !isTableVGroupDisplayNode(ancestor.type)) return ancestor;
        }
        return null;
      }
      if (item.children) {
        const found = walk(item.children, [...ancestors, item]);
        if (found) return found;
      }
    }
    return null;
  };
  return walk(nodes, []);
}

/** Nearest "groupable container" on the path from the node to the root; it decides the category of projected group rows. */
function findTableVGroupHolderContainer(nodes: TreeNode[], node: TreeNode): TreeNode | null {
  const walk = (list: TreeNode[], ancestors: TreeNode[]): TreeNode | null => {
    for (const item of list) {
      if (item === node || item.id === node.id) {
        for (let i = ancestors.length - 1; i >= 0; i--) {
          const ancestor = ancestors[i]!;
          if (tableVGroupKindOfContainerNode(ancestor)) return ancestor;
        }
        return null;
      }
      if (item.children) {
        const found = walk(item.children, [...ancestors, item]);
        if (found) return found;
      }
    }
    return null;
  };
  return walk(nodes, []);
}

function tableVGroupScopeHostOf(nodes: TreeNode[], node: TreeNode): TreeNode {
  return isTableVGroupDisplayNode(node.type) ? (findTableVGroupHostContainer(nodes, node) ?? node) : node;
}

/**
 * Derive the layout scope for any sidebar row. Containers and projected group
 * rows resolve identity fields up to their host container (simple display
 * modes fill row-side schema fields the container lacks; using them would
 * split reads and writes across two keys) while the container kind comes from
 * the nearest groupable holder. Groupable rows resolve to the container of
 * their own type; when none exists (a view row in a mixed simple list, say)
 * the empty scope fails scope-key derivation so the row can never join a
 * tables-kind layout.
 */
export function resolveTableVGroupScopeFromNode(nodes: TreeNode[], node: TreeNode | TableVGroupScope): TableVGroupScope {
  const row = node as Partial<TreeNode> & TableVGroupScope;
  if (row.objectType === "databases" || (row.type === "table-vgroup" && row.vgroupKind === "databases")) {
    return { connectionId: row.connectionId, catalog: row.catalog, linkedServer: row.linkedServer, objectType: "databases" };
  }
  const containerKind = isTableVGroupContainerNode(row as TreeNode) ? tableVGroupKindOfContainerNode(row as TreeNode) : null;
  if (containerKind) return { ...tableVGroupScopeFieldsOf(tableVGroupScopeHostOf(nodes, row as TreeNode)), objectType: containerKind };
  if (row.type === "table-vgroup") {
    const host = tableVGroupScopeHostOf(nodes, row as TreeNode);
    const holder = findTableVGroupHolderContainer(nodes, row as TreeNode);
    return { ...tableVGroupScopeFieldsOf(host), objectType: (holder && tableVGroupKindOfContainerNode(holder)) || "tables" };
  }
  if (row.type && isTableVGroupGroupableRowType(row.type)) {
    const holder = findTableVGroupContainerNode(nodes, tableVGroupScopeFieldsOf(row as TreeNode), row.label, row.type);
    // The holder subtree (including projected group levels) must hold the row directly (same id): labels can mismatch
    // across containers with the same name — a trigger row in a table-structure subgroup and one in the database-level
    // trigger list share a name but are different nodes. It's the subtree rather than the top level because grouped member
    // rows hang under table-vgroup rows and are still in the same container's scope (move/regroup actions start there).
    const holdsRow = (nodes?: TreeNode[]): boolean => (nodes ?? []).some((n) => n.id === row.id || (n.type === "table-vgroup" && holdsRow(n.children)));
    // A top-level member row (a type owned by exactly one container, like tables/views) is identified by container scope + label:
    // rows projected by search may not be loaded in the live tree yet (tables beyond the first page, rows merged from remote search),
    // so id checks would always fail and the "Move to group" context menu would offer only "New group" (#14228). The scope fields
    // and member type already narrow the container to one, so allow it; table-structure child rows (triggers etc., which risk
    // same-named cross-container clashes) still require the live tree to actually hold the id. Note that the tableName on
    // table/view rows is just a redundant identity field (buildTableTreeNodes) and doesn't make them structure child rows.
    const isStructuralChildRow =
      !!row.parentName ||
      // Partition/child table rows (buildPartitionTree) carry partitionParentName instead of parentName and are partition
      // tree structure rows: grouping them would write the partition name as a phantom member, so keep strict validation.
      !!(row as { partitionParentName?: unknown }).partitionParentName ||
      (!!row.tableName && row.type !== "table" && row.type !== "view" && row.type !== "materialized_view");
    if (!holder || (isStructuralChildRow && !holdsRow(holder.children))) return {};
    const host = tableVGroupScopeHostOf(nodes, holder);
    return { ...tableVGroupScopeFieldsOf(host), objectType: tableVGroupKindOfContainerNode(holder) ?? "tables" };
  }
  if (!row.type) {
    const container = findTableVGroupContainerNode(nodes, row as TableVGroupScope);
    return tableVGroupScopeFieldsOf(container ? tableVGroupScopeHostOf(nodes, container) : (row as TreeNode));
  }
  return {};
}

/**
 * Whether a drag with the given source row type may land on this container or
 * projected group row. Cross-kind drops would write phantom members into the
 * other kind's layout (and same-label members could evict real ones), so the
 * drop target resolution has to reject them up front.
 */
export function tableVGroupDropAcceptsRow(nodes: TreeNode[], target: TreeNode, rowType: TreeNode["type"]): boolean {
  const kind = target.type === "table-vgroup" ? tableVGroupKindOfContainerNode(findTableVGroupHolderContainer(nodes, target) ?? target) : tableVGroupKindOfContainerNode(target);
  return !!kind && !!TABLE_VGROUP_KIND_ROW_TYPES[kind][rowType];
}

/**
 * A pagination cursor at any depth means the list is incomplete: TDengine and others nest the last-page cursor under
 * a STABLE's child-table partition node, and looking only at the top level would treat a partial page as complete and wrongly delete group members.
 */
export function hasTableTreeLoadMore(nodes: readonly TreeNode[]): boolean {
  return nodes.some((node) => node.type === "load-more" || (node.children ? hasTableTreeLoadMore(node.children) : false));
}

/** Collect groupable row names in the subtree; collecting extra only makes cleanup more conservative, never deletes members wrongly. */
export function collectTableTreeNames(nodes: readonly TreeNode[], kind: TableVGroupObjectKind = "tables"): Set<string> {
  const rowTypes = TABLE_VGROUP_KIND_ROW_TYPES[kind];
  const names = new Set<string>();
  const walk = (list: readonly TreeNode[]) => {
    for (const node of list) {
      if (rowTypes[node.type] && node.label) names.add(node.label);
      if (node.children) walk(node.children);
    }
  };
  walk(nodes);
  return names;
}

/**
 * Drop layout members whose names are absent from a complete, unfiltered table
 * load (renamed or deleted tables). Callers must only pass complete lists —
 * paginated or filtered pages cannot decide membership. Groups themselves are
 * kept even when they end up empty: they are user-created structure, so an
 * empty group stays visible instead of vanishing with its last table.
 */
export function pruneTableVGroupMembers(layout: TableVGroupLayout, keepNames: ReadonlySet<string>): TableVGroupLayout {
  if (!hasTableVGroupEntries(layout)) return layout;
  let changed = false;
  const prune = (entries: TableVGroupOrderEntry[]): TableVGroupOrderEntry[] => {
    const out: TableVGroupOrderEntry[] = [];
    for (const entry of entries) {
      if (entry.type === "table") {
        if (keepNames.has(entry.name)) out.push(entry);
        else changed = true;
        continue;
      }
      const children = prune(entryChildren(entry));
      if (children.length !== entryChildren(entry).length) changed = true;
      out.push({ type: "group", id: entry.id, children });
    }
    return out;
  };
  const order = prune(cloneEntries(layout.order));
  return changed ? { enabled: layout.enabled, version: layout.version, groups: layout.groups, order } : layout;
}
