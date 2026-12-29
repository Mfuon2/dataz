import { describe, expect, it } from "vitest";
import { isCloseAllTabsShortcut, isSaveAllTabsShortcut } from "@/lib/editor/keyboardShortcuts";
import {
  closeOtherTabsDefaultShortcut,
  countShortcutConflictPairs,
  DEFAULT_SHORTCUT_SETTINGS,
  filterShortcutConflictsByVisibleIds,
  findCrossScopeShortcutConflicts,
  findShortcutConflict,
  foldAllDefaultShortcut,
  formatShortcut,
  gotoLineDefaultShortcut,
  isReservedShortcut,
  MACOS_RESERVED_SHORTCUTS,
  normalizeModifierOnlyShortcut,
  normalizeShortcutSettings,
  readNormalizedShortcutSettings,
  resolveCapturedShortcutEdit,
  selectionOccurrenceDefaultShortcut,
  selectLineEndsDefaultShortcut,
  SHORTCUT_DEFINITIONS,
  shortcutToCodeMirrorKey,
  toggleAiPanelDefaultShortcut,
  type ShortcutActionId,
  type ShortcutSettings,
} from "@/lib/editor/shortcutRegistry";

describe("shortcutRegistry editor actions", () => {
  const formatterEditorActionIds: ShortcutActionId[] = [
    "formatSql",
    "toggleLineComment",
    "toggleLineCommentAndAdvance",
    "toggleBlockComment",
    "indentMore",
    "indentLess",
    "joinLines",
    "duplicateLine",
    "deleteLine",
    "moveLineUp",
    "moveLineDown",
    "copyLineUp",
    "copyLineDown",
    "undo",
    "redo",
    "selectAll",
    "addNextSelectionOccurrence",
    "selectAllSelectionOccurrences",
    "uppercaseSelection",
    "lowercaseSelection",
    "toggleCaseSelection",
    "exPasteSqlInCondition",
    "toggleFold",
    "foldAll",
    "unfoldAll",
  ];
  const sidebarShortcutActionIds: ShortcutActionId[] = ["copySidebarSelection", "pasteSidebarSelection", "editSidebarConnection", "disconnectSidebarConnection", "viewTableDdl", "editSidebarTableStructure"];

  it("registers commit transaction as an unassigned global shortcut", () => {
    expect(SHORTCUT_DEFINITIONS.find((item) => item.id === "commitTransaction")).toMatchObject({
      id: "commitTransaction",
      labelKey: "settings.shortcutCommitTransaction",
      scope: "global",
      defaultShortcut: "",
    });
    expect(normalizeShortcutSettings().commitTransaction).toBe("");
  });

  it("registers convert-selection-to-delimited as an editor shortcut", () => {
    expect(SHORTCUT_DEFINITIONS.find((item) => item.id === "convertSelectionToDelimited")).toMatchObject({
      id: "convertSelectionToDelimited",
      labelKey: "settings.shortcutConvertSelectionToDelimited",
      scope: "editor",
      defaultShortcut: "Mod+Alt+,",
    });
    expect(DEFAULT_SHORTCUT_SETTINGS.convertSelectionToDelimited).toBe("Mod+Alt+,");
    expect(shortcutToCodeMirrorKey("Mod+Alt+,")).toBe("Mod-Alt-,");
  });

  it("registers copy-result-column shortcuts as unassigned global actions", () => {
    for (const column of [1, 2, 3, 4, 5]) {
      const id = `copyResultColumn${column}` as const;
      expect(SHORTCUT_DEFINITIONS.find((item) => item.id === id)).toMatchObject({
        id,
        labelKey: `settings.shortcutCopyResultColumn${column}`,
        scope: "global",
        defaultShortcut: "",
      });
      expect(DEFAULT_SHORTCUT_SETTINGS[id]).toBe("");
      expect(findShortcutConflict(id, `Alt+${column}`, normalizeShortcutSettings())).toBeNull();
      expect(normalizeShortcutSettings()[id]).toBe("");
    }
  });

  it("registers pagination navigation as unassigned grid shortcuts", () => {
    const paginationActions = [
      ["goToFirstPage", "settings.shortcutGoToFirstPage"],
      ["goToPreviousPage", "settings.shortcutGoToPreviousPage"],
      ["goToNextPage", "settings.shortcutGoToNextPage"],
      ["goToLastPage", "settings.shortcutGoToLastPage"],
    ] as const;

    for (const [id, labelKey] of paginationActions) {
      expect(SHORTCUT_DEFINITIONS.find((item) => item.id === id)).toMatchObject({ id, labelKey, scope: "grid", defaultShortcut: "" });
      expect(DEFAULT_SHORTCUT_SETTINGS[id]).toBe("");
    }
  });

  it("normalizes missing, legacy, cleared, and configured pagination shortcuts", () => {
    const missing = normalizeShortcutSettings();
    const legacy = normalizeShortcutSettings({ goToColumn: "Mod+G" });
    const configured = normalizeShortcutSettings({ goToFirstPage: "Alt+F1", goToPreviousPage: "Alt+F2", goToNextPage: "Alt+F3", goToLastPage: "Alt+F4" });

    for (const actionId of ["goToFirstPage", "goToPreviousPage", "goToNextPage", "goToLastPage"] as const) {
      expect(missing[actionId]).toBe("");
      expect(legacy[actionId]).toBe("");
    }
    expect(configured.goToFirstPage).toBe("Alt+F1");
    expect(configured.goToPreviousPage).toBe("Alt+F2");
    expect(configured.goToNextPage).toBe("Alt+F3");
    expect(configured.goToLastPage).toBe("Alt+F4");
    expect(configured.goToColumn).toBe("");
  });

  it("detects pagination shortcut conflicts in the grid scope", () => {
    const shortcuts = normalizeShortcutSettings({ goToFirstPage: "Alt+F1", goToPreviousPage: "Alt+F1" });

    expect(findShortcutConflict("goToFirstPage", shortcuts.goToFirstPage, shortcuts)).toBe("goToPreviousPage");
    expect(findShortcutConflict("goToFirstPage", "Mod+F", shortcuts)).toBeNull();
  });

  it("leaves focus-WHERE unassigned for new and existing settings and detects grid conflicts", () => {
    expect(DEFAULT_SHORTCUT_SETTINGS.focusWhere).toBe("");
    expect(normalizeShortcutSettings().focusWhere).toBe("");
    expect(normalizeShortcutSettings({ executeSql: "Mod+Enter" }).focusWhere).toBe("");
    expect(normalizeShortcutSettings({ focusWhere: "" }).focusWhere).toBe("");
    const shortcuts = normalizeShortcutSettings({ focusWhere: "Mod+D" });
    expect(shortcuts.focusWhere).toBe("Mod+D");
    expect(findShortcutConflict("focusWhere", shortcuts.focusWhere, shortcuts)).toBe("copyCurrentRow");
  });

  it("registers go to column as an unassigned grid shortcut", () => {
    const definition = SHORTCUT_DEFINITIONS.find((item) => item.id === "goToColumn");

    expect(definition).toMatchObject({
      labelKey: "settings.shortcutGoToColumn",
      scope: "grid",
      defaultShortcut: "",
    });
    expect(DEFAULT_SHORTCUT_SETTINGS.goToColumn).toBe("");
  });

  it("normalizes missing, legacy, cleared, and configured go-to-column settings", () => {
    expect(normalizeShortcutSettings().goToColumn).toBe("");
    expect(normalizeShortcutSettings({ executeSql: "Mod+Shift+Enter" }).goToColumn).toBe("");
    expect(normalizeShortcutSettings({ goToColumn: "" }).goToColumn).toBe("");
    expect(normalizeShortcutSettings({ goToColumn: "Mod+G" }).goToColumn).toBe("Mod+G");
  });

  it("detects go-to-column conflicts only within the grid scope", () => {
    const shortcuts = normalizeShortcutSettings({ goToColumn: "Mod+D" });

    expect(findShortcutConflict("goToColumn", shortcuts.goToColumn, shortcuts)).toBe("copyCurrentRow");
    expect(findShortcutConflict("goToColumn", "Mod+F", shortcuts)).toBeNull();
  });

  it("registers edit-cell F2 as a conflict-free grid default", () => {
    const definition = SHORTCUT_DEFINITIONS.find((item) => item.id === "editCell");

    expect(definition).toMatchObject({
      labelKey: "settings.shortcutEditCell",
      scope: "grid",
      defaultShortcut: "F2",
    });
    expect(DEFAULT_SHORTCUT_SETTINGS.editCell).toBe("F2");
    expect(findShortcutConflict("editCell", DEFAULT_SHORTCUT_SETTINGS.editCell, DEFAULT_SHORTCUT_SETTINGS)).toBeNull();
  });

  it("registers copy-current-row Mod+D and edit-table-structure Mod+Shift+D as conflict-free grid defaults", () => {
    const definition = SHORTCUT_DEFINITIONS.find((item) => item.id === "editTableStructure");

    expect(definition).toMatchObject({
      labelKey: "settings.shortcutEditTableStructure",
      scope: "grid",
      defaultShortcut: "Mod+Shift+D",
    });
    expect(DEFAULT_SHORTCUT_SETTINGS.editTableStructure).toBe("Mod+Shift+D");
    expect(DEFAULT_SHORTCUT_SETTINGS.copyCurrentRow).toBe("Mod+D");
    expect(findShortcutConflict("editTableStructure", DEFAULT_SHORTCUT_SETTINGS.editTableStructure, DEFAULT_SHORTCUT_SETTINGS)).toBeNull();
    expect(findShortcutConflict("copyCurrentRow", DEFAULT_SHORTCUT_SETTINGS.copyCurrentRow, DEFAULT_SHORTCUT_SETTINGS)).toBeNull();
    expect(findShortcutConflict("duplicateLine", DEFAULT_SHORTCUT_SETTINGS.duplicateLine, DEFAULT_SHORTCUT_SETTINGS)).toBeNull();
  });

  it("restores copy-current-row Mod+D after the previous edit-structure migration", () => {
    expect(normalizeShortcutSettings()).toMatchObject({ editTableStructure: "Mod+Shift+D", copyCurrentRow: "Mod+D" });
    expect(normalizeShortcutSettings({ copyCurrentRow: "Mod+D" })).toMatchObject({ editTableStructure: "Mod+Shift+D", copyCurrentRow: "Mod+D" });
    expect(normalizeShortcutSettings({ copyCurrentRow: "Shift+Mod+C" })).toMatchObject({ editTableStructure: "Mod+Shift+D", copyCurrentRow: "Shift+Mod+C" });
    expect(normalizeShortcutSettings({ editTableStructure: "", copyCurrentRow: "Mod+D" })).toMatchObject({ editTableStructure: "", copyCurrentRow: "Mod+D" });
    expect(normalizeShortcutSettings({ editTableStructure: "Shift+Mod+D", copyCurrentRow: "Mod+D" })).toMatchObject({ editTableStructure: "Shift+Mod+D", copyCurrentRow: "Mod+D" });
    expect(normalizeShortcutSettings({ editTableStructure: "Mod+D", copyCurrentRow: "" })).toMatchObject({ editTableStructure: "Mod+Shift+D", copyCurrentRow: "Mod+D" });
  });

  it("registers the new-data-tab mouse modifier as a configurable sidebar shortcut", () => {
    const definition = SHORTCUT_DEFINITIONS.find((item) => item.id === "openDataInNewTab");

    expect(definition).toMatchObject({ scope: "sidebar", defaultShortcut: "Alt", inputKind: "modifier-only" });
    expect(DEFAULT_SHORTCUT_SETTINGS.openDataInNewTab).toBe("Alt");
    expect(formatShortcut(DEFAULT_SHORTCUT_SETTINGS.openDataInNewTab, "MacIntel")).toBe("Alt");
  });

  it("registers a conflict-free DBeaver-style shortcut for executing all SQL", () => {
    const definition = SHORTCUT_DEFINITIONS.find((item) => item.id === "executeAllSql");

    expect(definition).toMatchObject({ scope: "editor", defaultShortcut: "Alt+X" });
    expect(DEFAULT_SHORTCUT_SETTINGS.executeAllSql).toBe("Alt+X");
    expect(formatShortcut(DEFAULT_SHORTCUT_SETTINGS.executeAllSql, "MacIntel")).toBe("Alt+X");
    expect(formatShortcut(DEFAULT_SHORTCUT_SETTINGS.executeAllSql, "Win32")).toBe("Alt+X");
    expect(shortcutToCodeMirrorKey(DEFAULT_SHORTCUT_SETTINGS.executeAllSql)).toBe("Alt-x");
    expect(findShortcutConflict("executeAllSql", DEFAULT_SHORTCUT_SETTINGS.executeAllSql, DEFAULT_SHORTCUT_SETTINGS)).toBeNull();
  });

  it("registers a conflict-free DBeaver-style shortcut for executing in a new result tab", () => {
    const definition = SHORTCUT_DEFINITIONS.find((item) => item.id === "executeSqlInNewResultTab");

    expect(definition).toMatchObject({ scope: "editor", defaultShortcut: "Mod+\\" });
    expect(DEFAULT_SHORTCUT_SETTINGS.executeSqlInNewResultTab).toBe("Mod+\\");
    expect(formatShortcut(DEFAULT_SHORTCUT_SETTINGS.executeSqlInNewResultTab, "MacIntel")).toBe("Cmd+\\");
    expect(formatShortcut(DEFAULT_SHORTCUT_SETTINGS.executeSqlInNewResultTab, "Win32")).toBe("Ctrl+\\");
    expect(shortcutToCodeMirrorKey(DEFAULT_SHORTCUT_SETTINGS.executeSqlInNewResultTab)).toBe("Mod-\\");
    expect(findShortcutConflict("executeSqlInNewResultTab", DEFAULT_SHORTCUT_SETTINGS.executeSqlInNewResultTab, DEFAULT_SHORTCUT_SETTINGS)).toBeNull();
  });

  it("registers a conflict-free shortcut for expanding SELECT stars", () => {
    const definition = SHORTCUT_DEFINITIONS.find((item) => item.id === "expandSelectStar");

    expect(definition).toMatchObject({ scope: "editor", defaultShortcut: "Mod+Shift+X" });
    expect(shortcutToCodeMirrorKey(DEFAULT_SHORTCUT_SETTINGS.expandSelectStar)).toBe("Mod-Shift-x");
    expect(findShortcutConflict("expandSelectStar", DEFAULT_SHORTCUT_SETTINGS.expandSelectStar, DEFAULT_SHORTCUT_SETTINGS)).toBeNull();
  });

  it("registers a configurable editor shortcut for the explain plan", () => {
    const definition = SHORTCUT_DEFINITIONS.find((item) => item.id === "explainSql");

    expect(definition).toMatchObject({ labelKey: "toolbar.explainPlan", scope: "editor", defaultShortcut: "Mod+E" });
    expect(shortcutToCodeMirrorKey(DEFAULT_SHORTCUT_SETTINGS.explainSql)).toBe("Mod-e");
    expect(findShortcutConflict("explainSql", "Mod+E", DEFAULT_SHORTCUT_SETTINGS)).toBeNull();
  });

  it("registers a configurable editor shortcut for selecting the current statement", () => {
    const definition = SHORTCUT_DEFINITIONS.find((item) => item.id === "selectCurrentStatement");

    expect(definition).toMatchObject({ labelKey: "settings.shortcutSelectCurrentStatement", scope: "editor", defaultShortcut: "Mod+Shift+E" });
    expect(shortcutToCodeMirrorKey(DEFAULT_SHORTCUT_SETTINGS.selectCurrentStatement)).toBe("Mod-Shift-e");
    expect(findShortcutConflict("selectCurrentStatement", DEFAULT_SHORTCUT_SETTINGS.selectCurrentStatement, DEFAULT_SHORTCUT_SETTINGS)).toBeNull();
    // Sharing a key with the sidebar's "Disconnect" is an intentional cross-scope reuse (warning only; doesn't affect triggering in the editor)
    expect(findCrossScopeShortcutConflicts(DEFAULT_SHORTCUT_SETTINGS).selectCurrentStatement).toContain("disconnectSidebarConnection");
  });

  it("registers conflict-free statement navigation shortcuts", () => {
    const previous = SHORTCUT_DEFINITIONS.find((item) => item.id === "previousStatement");
    const next = SHORTCUT_DEFINITIONS.find((item) => item.id === "nextStatement");
    const start = SHORTCUT_DEFINITIONS.find((item) => item.id === "statementStart");

    expect(previous).toMatchObject({ labelKey: "settings.shortcutPreviousStatement", scope: "editor", defaultShortcut: "Ctrl+Shift+ArrowUp" });
    expect(next).toMatchObject({ labelKey: "settings.shortcutNextStatement", scope: "editor", defaultShortcut: "Ctrl+Shift+ArrowDown" });
    expect(start).toMatchObject({ labelKey: "settings.shortcutStatementStart", scope: "editor", defaultShortcut: "Alt+Home" });

    for (const id of ["previousStatement", "nextStatement", "statementStart"] as const) {
      expect(DEFAULT_SHORTCUT_SETTINGS[id]).toBe(SHORTCUT_DEFINITIONS.find((item) => item.id === id)?.defaultShortcut);
      expect(shortcutToCodeMirrorKey(DEFAULT_SHORTCUT_SETTINGS[id])).not.toBe("");
      expect(findShortcutConflict(id, DEFAULT_SHORTCUT_SETTINGS[id], DEFAULT_SHORTCUT_SETTINGS)).toBeNull();
    }
  });

  it("registers conflict-free line bookmark shortcuts", () => {
    const toggle = SHORTCUT_DEFINITIONS.find((item) => item.id === "toggleBookmark");
    const next = SHORTCUT_DEFINITIONS.find((item) => item.id === "nextBookmark");
    const previous = SHORTCUT_DEFINITIONS.find((item) => item.id === "previousBookmark");

    expect(toggle).toMatchObject({ labelKey: "settings.shortcutToggleBookmark", scope: "editor", defaultShortcut: "Mod+F2" });
    expect(next).toMatchObject({ labelKey: "settings.shortcutNextBookmark", scope: "editor", defaultShortcut: "F2" });
    expect(previous).toMatchObject({ labelKey: "settings.shortcutPreviousBookmark", scope: "editor", defaultShortcut: "Shift+F2" });

    for (const id of ["toggleBookmark", "nextBookmark", "previousBookmark"] as const) {
      expect(DEFAULT_SHORTCUT_SETTINGS[id]).toBe(SHORTCUT_DEFINITIONS.find((item) => item.id === id)?.defaultShortcut);
      expect(shortcutToCodeMirrorKey(DEFAULT_SHORTCUT_SETTINGS[id])).not.toBe("");
      expect(findShortcutConflict(id, DEFAULT_SHORTCUT_SETTINGS[id], DEFAULT_SHORTCUT_SETTINGS)).toBeNull();
    }
  });

  it("keeps current-view search and editor find contextual on Mod+F", () => {
    const focusSearch = SHORTCUT_DEFINITIONS.find((item) => item.id === "focusSearch");
    const find = SHORTCUT_DEFINITIONS.find((item) => item.id === "find");

    expect(focusSearch).toMatchObject({ scope: "global", defaultShortcut: "Mod+F" });
    expect(find).toMatchObject({ scope: "editor", defaultShortcut: "Mod+F" });
    expect(findShortcutConflict("focusSearch", DEFAULT_SHORTCUT_SETTINGS.focusSearch, DEFAULT_SHORTCUT_SETTINGS)).toBeNull();
    expect(findShortcutConflict("find", DEFAULT_SHORTCUT_SETTINGS.find, DEFAULT_SHORTCUT_SETTINGS)).toBeNull();
  });

  it("registers conflict-free global shortcuts for the toolbar connection, database, and schema pickers", () => {
    const pickerDefaults: Array<[ShortcutActionId, string]> = [
      ["openConnectionPicker", "Mod+Alt+C"],
      ["openDatabasePicker", "Mod+Alt+D"],
      ["openSchemaPicker", "Mod+Alt+S"],
    ];

    for (const [id, defaultShortcut] of pickerDefaults) {
      const definition = SHORTCUT_DEFINITIONS.find((item) => item.id === id);
      expect(definition).toMatchObject({ labelKey: `settings.shortcut${id[0]!.toUpperCase()}${id.slice(1)}`, scope: "global", defaultShortcut });
      expect(DEFAULT_SHORTCUT_SETTINGS[id]).toBe(defaultShortcut);
      expect(findShortcutConflict(id, defaultShortcut, DEFAULT_SHORTCUT_SETTINGS)).toBeNull();
    }
  });

  it("registers a conflict-free global shortcut for Zen mode", () => {
    const definition = SHORTCUT_DEFINITIONS.find((item) => item.id === "toggleZenMode");

    expect(definition).toMatchObject({ labelKey: "settings.shortcutToggleZenMode", scope: "global", defaultShortcut: "Shift+Mod+F12" });
    expect(DEFAULT_SHORTCUT_SETTINGS.toggleZenMode).toBe("Shift+Mod+F12");
    expect(findShortcutConflict("toggleZenMode", DEFAULT_SHORTCUT_SETTINGS.toggleZenMode, DEFAULT_SHORTCUT_SETTINGS)).toBeNull();
  });

  it("uses a platform-specific shortcut for toggling the AI panel", () => {
    const definition = SHORTCUT_DEFINITIONS.find((item) => item.id === "toggleAiPanel");

    expect(definition).toMatchObject({ id: "toggleAiPanel", labelKey: "settings.shortcutToggleAiPanel", scope: "global" });
    expect(toggleAiPanelDefaultShortcut("MacIntel")).toBe("Ctrl+Mod+I");
    expect(toggleAiPanelDefaultShortcut("Win32")).toBe("Ctrl+Alt+I");
    expect(normalizeShortcutSettings({ toggleAiPanel: "Ctrl+Alt+I" }, "MacIntel").toggleAiPanel).toBe("Ctrl+Mod+I");
    expect(normalizeShortcutSettings({ toggleAiPanel: "Ctrl+Mod+I" }, "Win32").toggleAiPanel).toBe("Ctrl+Alt+I");
    expect(findShortcutConflict("toggleAiPanel", normalizeShortcutSettings().toggleAiPanel, normalizeShortcutSettings())).toBeNull();
  });

  it("uses Shift+Enter for inserting a complete line below", () => {
    const definition = SHORTCUT_DEFINITIONS.find((item) => item.id === "insertLineBelow");

    expect(definition).toMatchObject({ scope: "editor", defaultShortcut: "Shift+Enter" });
    expect(DEFAULT_SHORTCUT_SETTINGS.insertLineBelow).toBe("Shift+Enter");
    expect(shortcutToCodeMirrorKey(DEFAULT_SHORTCUT_SETTINGS.insertLineBelow)).toBe("Shift-Enter");
    expect(findShortcutConflict("insertLineBelow", DEFAULT_SHORTCUT_SETTINGS.insertLineBelow, DEFAULT_SHORTCUT_SETTINGS)).toBeNull();
  });

  it("registers a conflict-free platform shortcut for joining lines", () => {
    const definition = SHORTCUT_DEFINITIONS.find((item) => item.id === "joinLines");

    expect(definition).toMatchObject({ scope: "editor", defaultShortcut: "Mod+J" });
    expect(DEFAULT_SHORTCUT_SETTINGS.joinLines).toBe("Mod+J");
    expect(formatShortcut(DEFAULT_SHORTCUT_SETTINGS.joinLines, "MacIntel")).toBe("Cmd+J");
    expect(formatShortcut(DEFAULT_SHORTCUT_SETTINGS.joinLines, "Win32")).toBe("Ctrl+J");
    expect(shortcutToCodeMirrorKey(DEFAULT_SHORTCUT_SETTINGS.joinLines)).toBe("Mod-j");
    expect(findShortcutConflict("joinLines", DEFAULT_SHORTCUT_SETTINGS.joinLines, DEFAULT_SHORTCUT_SETTINGS)).toBeNull();
  });

  it("resolves the close-other-tabs default per platform and heals cross-platform synced defaults", () => {
    // This test environment (darwin): defaults should be the macOS combos
    expect(DEFAULT_SHORTCUT_SETTINGS.closeOtherTabs).toBe(closeOtherTabsDefaultShortcut());
    expect(closeOtherTabsDefaultShortcut("MacIntel")).toBe("Alt+Mod+W");
    // Windows/Linux exclude Ctrl+Alt (AltGr) and Ctrl+Shift+W (browser-reserved close-window key)
    expect(closeOtherTabsDefaultShortcut("Win32")).toBe("Shift+Alt+W");
    expect(closeOtherTabsDefaultShortcut("Linux x86_64")).toBe("Shift+Alt+W");
    // Cloud sync brought over another platform's defaults: treat as not customized and restore per the local platform
    expect(normalizeShortcutSettings({ closeOtherTabs: "Alt+Mod+W" }).closeOtherTabs).toBe(closeOtherTabsDefaultShortcut());
    expect(normalizeShortcutSettings({ closeOtherTabs: "Shift+Alt+W" }).closeOtherTabs).toBe(closeOtherTabsDefaultShortcut());
    // Combos the user really customized are kept as-is
    expect(normalizeShortcutSettings({ closeOtherTabs: "Shift+Mod+O" }).closeOtherTabs).toBe("Shift+Mod+O");
  });

  it("uses the platform modifier for closing tabs and migrates the legacy Meta default", () => {
    expect(DEFAULT_SHORTCUT_SETTINGS.closeTab).toBe("Mod+W");
    expect(formatShortcut(DEFAULT_SHORTCUT_SETTINGS.closeTab, "Win32")).toBe("Ctrl+W");
    expect(formatShortcut(DEFAULT_SHORTCUT_SETTINGS.closeTab, "MacIntel")).toBe("Cmd+W");
    expect(normalizeShortcutSettings({ closeTab: "Meta+W" }).closeTab).toBe("Mod+W");
    expect(normalizeShortcutSettings({ closeTab: "Shift+Mod+W" }).closeTab).toBe("Shift+Mod+W");
    expect(normalizeShortcutSettings({ closeTab: "" }).closeTab).toBe("");
  });

  it("registers reopenClosedTab as a global shortcut with Shift+Mod+T default", () => {
    const definition = SHORTCUT_DEFINITIONS.find((item) => item.id === "reopenClosedTab");
    expect(definition).toMatchObject({
      id: "reopenClosedTab",
      labelKey: "settings.shortcutReopenClosedTab",
      scope: "global",
      defaultShortcut: "Shift+Mod+T",
    });
    expect(DEFAULT_SHORTCUT_SETTINGS.reopenClosedTab).toBe("Shift+Mod+T");
    expect(formatShortcut(DEFAULT_SHORTCUT_SETTINGS.reopenClosedTab, "Win32")).toBe("Ctrl+Shift+T");
    expect(formatShortcut(DEFAULT_SHORTCUT_SETTINGS.reopenClosedTab, "MacIntel")).toBe("Shift+Cmd+T");
    expect(findShortcutConflict("reopenClosedTab", DEFAULT_SHORTCUT_SETTINGS.reopenClosedTab, DEFAULT_SHORTCUT_SETTINGS)).toBeNull();
  });

  it("registers closeWindow as a global shortcut with Shift+Mod+W default", () => {
    const definition = SHORTCUT_DEFINITIONS.find((item) => item.id === "closeWindow");
    expect(definition).toMatchObject({
      id: "closeWindow",
      labelKey: "settings.shortcutCloseWindow",
      scope: "global",
      defaultShortcut: "Shift+Mod+W",
    });
    expect(DEFAULT_SHORTCUT_SETTINGS.closeWindow).toBe("Shift+Mod+W");
    expect(formatShortcut(DEFAULT_SHORTCUT_SETTINGS.closeWindow, "Win32")).toBe("Ctrl+Shift+W");
    expect(formatShortcut(DEFAULT_SHORTCUT_SETTINGS.closeWindow, "MacIntel")).toBe("Shift+Cmd+W");
    expect(normalizeShortcutSettings({ closeWindow: "Mod+Alt+W" }).closeWindow).toBe("Mod+Alt+W");
    expect(normalizeShortcutSettings({ closeWindow: "" }).closeWindow).toBe("");
  });

  it("registers closeAllTabs as an unbound global shortcut that users can assign", () => {
    const definition = SHORTCUT_DEFINITIONS.find((item) => item.id === "closeAllTabs");
    expect(definition).toMatchObject({
      id: "closeAllTabs",
      labelKey: "contextMenu.closeAllTabs",
      scope: "global",
      defaultShortcut: "",
    });
    // No default key: stays unbound for the user to assign in settings
    expect(DEFAULT_SHORTCUT_SETTINGS.closeAllTabs).toBe("");
    expect(normalizeShortcutSettings({}).closeAllTabs).toBe("");
    expect(normalizeShortcutSettings({ closeAllTabs: "Shift+Mod+Alt+W" }).closeAllTabs).toBe("Shift+Mod+Alt+W");
    expect(normalizeShortcutSettings({ closeAllTabs: "" }).closeAllTabs).toBe("");
    const event = { key: "w", shiftKey: true, metaKey: true, altKey: true };
    // Takes effect once explicitly assigned; never triggers while unbound by default
    expect(isCloseAllTabsShortcut(event, { closeAllTabs: "Shift+Mod+Alt+W" }, "MacIntel")).toBe(true);
    expect(isCloseAllTabsShortcut(event, {}, "MacIntel")).toBe(false);
  });

  it("registers saveAllTabs as an unbound global shortcut that users can assign", () => {
    const definition = SHORTCUT_DEFINITIONS.find((item) => item.id === "saveAllTabs");
    expect(definition).toMatchObject({
      id: "saveAllTabs",
      labelKey: "contextMenu.saveAllTabs",
      scope: "global",
      defaultShortcut: "",
    });
    expect(DEFAULT_SHORTCUT_SETTINGS.saveAllTabs).toBe("");
    expect(normalizeShortcutSettings({}).saveAllTabs).toBe("");
    expect(normalizeShortcutSettings({ saveAllTabs: "Shift+Mod+Alt+S" }).saveAllTabs).toBe("Shift+Mod+Alt+S");
    expect(normalizeShortcutSettings({ saveAllTabs: "" }).saveAllTabs).toBe("");
    const event = { key: "s", shiftKey: true, metaKey: true, altKey: true };
    expect(isSaveAllTabsShortcut(event, { saveAllTabs: "Shift+Mod+Alt+S" }, "MacIntel")).toBe(true);
    expect(isSaveAllTabsShortcut(event, {}, "MacIntel")).toBe(false);
  });

  it("normalizes custom, cleared, and invalid modifier-only shortcuts", () => {
    expect(normalizeShortcutSettings({ openDataInNewTab: "Shift" }).openDataInNewTab).toBe("Shift");
    expect(normalizeShortcutSettings({ openDataInNewTab: "" }).openDataInNewTab).toBe("");
    expect(normalizeShortcutSettings({ openDataInNewTab: "Mod+Enter" }).openDataInNewTab).toBe("Alt");
    expect(normalizeModifierOnlyShortcut("Control")).toBe("Ctrl");
  });

  it("registers formatter editor shortcuts in the generic editor scope", () => {
    for (const actionId of formatterEditorActionIds) {
      const definition = SHORTCUT_DEFINITIONS.find((item) => item.id === actionId);

      expect(definition?.scope).toBe("editor");
      expect(DEFAULT_SHORTCUT_SETTINGS[actionId]).toBe(definition?.defaultShortcut);
    }
  });

  it("normalizes missing formatter editor shortcuts to their generic defaults", () => {
    const shortcuts = normalizeShortcutSettings({ executeSql: "Mod+Shift+Enter" });

    expect(shortcuts.executeSql).toBe("Mod+Shift+Enter");
    expect(shortcuts.formatSql).toBe("Shift+Mod+F");
    expect(shortcuts.toggleLineComment).toBe("Mod+/");
    expect(shortcuts.toggleLineCommentAndAdvance).toBe("");
    expect(shortcuts.toggleBlockComment).toBe("Shift+Alt+A");
    expect(shortcuts.indentMore).toBe("");
    expect(shortcuts.indentLess).toBe("Shift+Tab");
    expect(shortcuts.joinLines).toBe("Mod+J");
    expect(shortcuts.duplicateLine).toBe("Mod+D");
    expect(shortcuts.deleteLine).toBe("Shift+Mod+K");
    expect(shortcuts.moveLineUp).toBe("Alt+ArrowUp");
    expect(shortcuts.moveLineDown).toBe("Alt+ArrowDown");
    expect(shortcuts.copyLineUp).toBe("Shift+Alt+ArrowUp");
    expect(shortcuts.copyLineDown).toBe("Shift+Alt+ArrowDown");
    expect(shortcuts.undo).toBe("Mod+Z");
    expect(shortcuts.redo).toBe("Shift+Mod+Z");
    expect(shortcuts.selectAll).toBe("Mod+A");
    expect(shortcuts.extendSelection).toBe("Alt+W");
    // The test platform (Linux runner) resolves to the non-mac default key; the mac variant is asserted separately below.
    expect(shortcuts.addNextSelectionOccurrence).toBe(selectionOccurrenceDefaultShortcut("addNextSelectionOccurrence"));
    expect(shortcuts.selectAllSelectionOccurrences).toBe(selectionOccurrenceDefaultShortcut("selectAllSelectionOccurrences"));
    expect(shortcuts.uppercaseSelection).toBe("Shift+Alt+U");
    expect(shortcuts.lowercaseSelection).toBe("Shift+Alt+L");
    expect(shortcuts.toggleCaseSelection).toBe("Mod+Shift+U");
    expect(shortcuts.exPasteSqlInCondition).toBe("");
    expect(shortcuts.toggleFold).toBe("Mod+.");
    expect(shortcuts.foldAll).toBe(foldAllDefaultShortcut("foldAll"));
    expect(shortcuts.unfoldAll).toBe(foldAllDefaultShortcut("unfoldAll"));
  });

  it("uses platform-safe fold-all defaults and migrates the colliding defaults", () => {
    expect(foldAllDefaultShortcut("foldAll", "MacIntel")).toBe("Ctrl+Alt+[");
    expect(foldAllDefaultShortcut("unfoldAll", "MacIntel")).toBe("Ctrl+Alt+]");
    expect(foldAllDefaultShortcut("foldAll", "Win32")).toBe("Shift+Alt+[");
    expect(foldAllDefaultShortcut("unfoldAll", "Linux x86_64")).toBe("Shift+Alt+]");
    expect(normalizeShortcutSettings({ foldAll: "Mod+Alt+[", unfoldAll: "Mod+Alt+]" }, "MacIntel")).toMatchObject({ foldAll: "Ctrl+Alt+[", unfoldAll: "Ctrl+Alt+]" });
    expect(normalizeShortcutSettings({ foldAll: "Ctrl+Alt+[", unfoldAll: "Ctrl+Alt+]" }, "Win32")).toMatchObject({ foldAll: "Shift+Alt+[", unfoldAll: "Shift+Alt+]" });
    expect(normalizeShortcutSettings({ foldAll: "", unfoldAll: "" }, "Win32")).toMatchObject({ foldAll: "", unfoldAll: "" });
  });

  it("registers toggle case as a configurable editor shortcut (#5085)", () => {
    const definition = SHORTCUT_DEFINITIONS.find((item) => item.id === "toggleCaseSelection");

    expect(definition).toMatchObject({ scope: "editor", defaultShortcut: "Mod+Shift+U", labelKey: "settings.shortcutToggleCaseSelection" });
    expect(DEFAULT_SHORTCUT_SETTINGS.toggleCaseSelection).toBe("Mod+Shift+U");
  });

  it("registers IntelliJ-style extend selection as a configurable editor shortcut", () => {
    const definition = SHORTCUT_DEFINITIONS.find((item) => item.id === "extendSelection");

    expect(definition).toMatchObject({ scope: "editor", defaultShortcut: "Alt+W" });
    expect(DEFAULT_SHORTCUT_SETTINGS.extendSelection).toBe("Alt+W");
  });

  it("registers occurrence selection shortcuts for query editor multi-selection", () => {
    const next = SHORTCUT_DEFINITIONS.find((item) => item.id === "addNextSelectionOccurrence");
    const all = SHORTCUT_DEFINITIONS.find((item) => item.id === "selectAllSelectionOccurrences");

    expect(next).toMatchObject({ scope: "editor", defaultShortcut: "Ctrl+G" });
    expect(all).toMatchObject({ scope: "editor", defaultShortcut: "Ctrl+Mod+G" });
    expect(findShortcutConflict("selectAllSelectionOccurrences", DEFAULT_SHORTCUT_SETTINGS.selectAllSelectionOccurrences, DEFAULT_SHORTCUT_SETTINGS)).toBeNull();
  });

  it("registers the VS Code-style select-line-ends shortcut", () => {
    const definition = SHORTCUT_DEFINITIONS.find((item) => item.id === "selectLineEnds");
    expect(definition).toMatchObject({ scope: "editor", defaultShortcut: "Alt+Shift+I", labelKey: "settings.shortcutSelectLineEnds" });
    expect(selectLineEndsDefaultShortcut("MacIntel")).toBe("Alt+Shift+I");
    expect(selectLineEndsDefaultShortcut("Win32")).toBe("Alt+Shift+I");
    expect(shortcutToCodeMirrorKey(selectLineEndsDefaultShortcut("MacIntel"))).toBe("Alt-Shift-i");
  });

  it("resolves occurrence selection defaults per platform", () => {
    expect(selectionOccurrenceDefaultShortcut("addNextSelectionOccurrence", "MacIntel")).toBe("Ctrl+G");
    expect(selectionOccurrenceDefaultShortcut("selectAllSelectionOccurrences", "MacIntel")).toBe("Ctrl+Mod+G");
    // Ctrl+Mod+G is unreachable on non-mac (CodeMirror expands Mod→Ctrl) and
    // Ctrl+G there is find-next, so Windows/Linux use the JetBrains-style keys.
    expect(selectionOccurrenceDefaultShortcut("addNextSelectionOccurrence", "Win32")).toBe("Alt+J");
    expect(selectionOccurrenceDefaultShortcut("selectAllSelectionOccurrences", "Win32")).toBe("Ctrl+Alt+Shift+J");
    expect(selectionOccurrenceDefaultShortcut("addNextSelectionOccurrence", "Linux x86_64")).toBe("Alt+J");
    expect(selectionOccurrenceDefaultShortcut("selectAllSelectionOccurrences", "Linux x86_64")).toBe("Ctrl+Alt+Shift+J");
    // Both platform defaults must survive the CodeMirror key conversion.
    expect(shortcutToCodeMirrorKey(selectionOccurrenceDefaultShortcut("selectAllSelectionOccurrences", "Win32"))).toBe("Ctrl-Alt-Shift-j");
    expect(shortcutToCodeMirrorKey(selectionOccurrenceDefaultShortcut("addNextSelectionOccurrence", "Win32"))).toBe("Alt-j");
  });

  it("registers an IDEA/DataGrip-style Alt+/ shortcut for manually triggering completion", () => {
    const definition = SHORTCUT_DEFINITIONS.find((item) => item.id === "triggerCompletion");

    expect(definition).toMatchObject({ scope: "editor", defaultShortcut: "Alt+/" });
    expect(DEFAULT_SHORTCUT_SETTINGS.triggerCompletion).toBe("Alt+/");
    expect(formatShortcut(DEFAULT_SHORTCUT_SETTINGS.triggerCompletion, "Win32")).toBe("Alt+/");
    expect(formatShortcut(DEFAULT_SHORTCUT_SETTINGS.triggerCompletion, "MacIntel")).toBe("Alt+/");
    expect(shortcutToCodeMirrorKey(DEFAULT_SHORTCUT_SETTINGS.triggerCompletion)).toBe("Alt-/");
    expect(findShortcutConflict("triggerCompletion", DEFAULT_SHORTCUT_SETTINGS.triggerCompletion, DEFAULT_SHORTCUT_SETTINGS)).toBeNull();
  });

  it("detects conflicts between formatter editor shortcuts and other editor shortcuts", () => {
    const shortcuts = normalizeShortcutSettings({ duplicateLine: "Mod+F" });

    expect(findShortcutConflict("duplicateLine", shortcuts.duplicateLine, shortcuts)).toBe("find");
  });

  it("detects conflicts for SQL selection case shortcuts", () => {
    const shortcuts = normalizeShortcutSettings({ uppercaseSelection: "Mod+A" });

    expect(findShortcutConflict("uppercaseSelection", shortcuts.uppercaseSelection, shortcuts)).toBe("selectAll");
  });

  it("registers sidebar shortcuts in the sidebar scope", () => {
    for (const actionId of sidebarShortcutActionIds) {
      const definition = SHORTCUT_DEFINITIONS.find((item) => item.id === actionId);

      expect(definition?.scope).toBe("sidebar");
      expect(DEFAULT_SHORTCUT_SETTINGS[actionId]).toBe(definition?.defaultShortcut);
    }
  });

  it("registers editSidebarTableStructure F4 as a conflict-free sidebar default", () => {
    const definition = SHORTCUT_DEFINITIONS.find((item) => item.id === "editSidebarTableStructure");
    expect(definition).toMatchObject({ scope: "sidebar", defaultShortcut: "F4", labelKey: "settings.shortcutEditSidebarTableStructure" });
    expect(DEFAULT_SHORTCUT_SETTINGS.editSidebarTableStructure).toBe("F4");
    expect(findShortcutConflict("editSidebarTableStructure", DEFAULT_SHORTCUT_SETTINGS.editSidebarTableStructure, DEFAULT_SHORTCUT_SETTINGS)).toBeNull();
  });

  it("detects conflicts only within sidebar shortcuts", () => {
    const shortcuts = normalizeShortcutSettings({ copySidebarSelection: "Mod+E" });

    expect(findShortcutConflict("copySidebarSelection", shortcuts.copySidebarSelection, shortcuts)).toBe("editSidebarConnection");
    expect(findShortcutConflict("copyCurrentRow", shortcuts.copyCurrentRow, shortcuts)).toBe(null);
  });

  it("formats Ctrl before Shift on Windows", () => {
    expect(formatShortcut("Shift+Mod+F", "Win32")).toBe("Ctrl+Shift+F");
  });

  it("converts plus-key shortcuts for CodeMirror keymaps", () => {
    expect(shortcutToCodeMirrorKey("Mod+Plus")).toBe("Mod-+");
    expect(shortcutToCodeMirrorKey("Shift+Mod++")).toBe("Shift-Mod-+");
  });

  it("converts slash shortcuts for CodeMirror keymaps", () => {
    expect(shortcutToCodeMirrorKey("Mod+/")).toBe("Mod-/");
  });

  it("converts multi-stroke shortcuts for CodeMirror keymaps", () => {
    expect(shortcutToCodeMirrorKey("Ctrl+K Ctrl+C")).toBe("Ctrl-k Ctrl-c");
  });

  it("reserves only the macOS Hide combinations that the app menu owns", () => {
    expect(MACOS_RESERVED_SHORTCUTS).toEqual(new Set(["Mod+H", "Alt+Mod+H"]));
    // Meta+H and Mod+H are the same key on macOS; Shift+Mod+H is NOT reserved
    // because no menu key equivalent uses the shifted form.
    expect(isReservedShortcut("Mod+H", "MacIntel")).toBe(true);
    expect(isReservedShortcut("Meta+H", "MacIntel")).toBe(true);
    expect(isReservedShortcut("Cmd+H", "MacIntel")).toBe(true);
    expect(isReservedShortcut("Alt+Mod+H", "MacIntel")).toBe(true);
    // eventToShortcut records ⌥⌘H as Mod+Alt+H (different modifier order), so the comparison must be order-insensitive.
    expect(isReservedShortcut("Mod+Alt+H", "MacIntel")).toBe(true);
    expect(isReservedShortcut("Meta+Alt+H", "MacIntel")).toBe(true);
    // Counterexample: Ctrl+H / Control+H are the same physical combo (CodeMirror's deleteCharBackward),
    // not a Dataz app menu accelerator, and must never be mistaken for a reserved key.
    expect(isReservedShortcut("Ctrl+H", "MacIntel")).toBe(false);
    expect(isReservedShortcut("Control+H", "MacIntel")).toBe(false);
    expect(isReservedShortcut("Shift+Mod+H", "MacIntel")).toBe(false);
    expect(isReservedShortcut("Mod+R", "MacIntel")).toBe(false);
    // On Windows/Linux Mod expands to Ctrl, so Ctrl+H stays a legitimate replace alias.
    expect(isReservedShortcut("Mod+H", "Win32")).toBe(false);
    expect(isReservedShortcut("Mod+H", "Linux x86_64")).toBe(false);
  });

  it("repairs a mac-synced reserved replace/find shortcut to the platform default", () => {
    // Cloud sync carried Windows' Ctrl+H as an explicit replace binding to macOS; this should be repaired
    // to the action's macOS platform default Mod+R (rather than cleared), so ⌘H isn't hijacked.
    expect(normalizeShortcutSettings({ replace: "Mod+H" }, "MacIntel").replace).toBe("Mod+R");
    expect(normalizeShortcutSettings({ replace: "Meta+H" }, "MacIntel").replace).toBe("Mod+R");
    expect(normalizeShortcutSettings({ replace: "Alt+Mod+H" }, "MacIntel").replace).toBe("Mod+R");
    // eventToShortcut records ⌥⌘H as Mod+Alt+H; both orders must be repaired to the platform default.
    expect(normalizeShortcutSettings({ replace: "Mod+Alt+H" }, "MacIntel").replace).toBe("Mod+R");
    expect(normalizeShortcutSettings({ find: "Mod+H" }, "MacIntel").find).toBe("Mod+F");
    // ⌃H isn't a reserved key: hand-edited or synced ⌃H bindings are kept as-is, never repaired.
    expect(normalizeShortcutSettings({ replace: "Ctrl+H" }, "MacIntel").replace).toBe("Ctrl+H");
    // The non-reserved Shift+Mod+H is kept as-is, and other actions' defaults are unaffected.
    expect(normalizeShortcutSettings({ replace: "Shift+Mod+H" }, "MacIntel").replace).toBe("Shift+Mod+H");
    expect(normalizeShortcutSettings({ replace: "Mod+R" }, "MacIntel").replace).toBe("Mod+R");
    expect(normalizeShortcutSettings({ replace: "Mod+H" }, "MacIntel").find).toBe("Mod+F");
    // On Windows/Linux Mod+H = Ctrl+H must be kept as-is (the normal replace key).
    expect(normalizeShortcutSettings({ replace: "Mod+H" }, "Win32").replace).toBe("Mod+H");
    expect(normalizeShortcutSettings({ replace: "Mod+H" }, "Linux x86_64").replace).toBe("Mod+H");
  });

  it("clears a reserved-key repair when the platform default is already occupied by an explicit config", () => {
    // find's platform default is Mod+F. If the user explicitly set formatSql to Mod+F and find was
    // carried in by cloud sync/old config as the macOS reserved key ⌘H, repair would restore find to Mod+F and take over
    // formatSql: QueryEditor.vue's keymap registers find before formatSql,
    // first match runs first, so formatSql would become unreachable. The user's explicit config must win, so a repaired action
    // whose default is taken can only be cleared ("" = unbound), not forced back to the default.
    const findOccupied = normalizeShortcutSettings({ find: "Mod+H", formatSql: "Mod+F" }, "MacIntel");
    expect(findOccupied.find).toBe("");
    expect(findOccupied.formatSql).toBe("Mod+F");
    // Likewise, clear replace when its platform default Mod+R conflicts with an explicitly configured formatSql.
    const replaceOccupied = normalizeShortcutSettings({ replace: "Mod+H", formatSql: "Mod+R" }, "MacIntel");
    expect(replaceOccupied.replace).toBe("");
    expect(replaceOccupied.formatSql).toBe("Mod+R");
    // With no conflict, repair to the platform default as before.
    expect(normalizeShortcutSettings({ replace: "Mod+H" }, "MacIntel").replace).toBe("Mod+R");
    expect(normalizeShortcutSettings({ find: "Mod+H" }, "MacIntel").find).toBe("Mod+F");
    // Don't clear when the occupant only comes from defaults (not explicitly configured); ⌃H isn't a reserved key and is kept as-is.
    expect(normalizeShortcutSettings({ find: "Mod+H", replace: "Ctrl+H" }, "MacIntel").find).toBe("Mod+F");
    expect(normalizeShortcutSettings({ replace: "Ctrl+H" }, "MacIntel").replace).toBe("Ctrl+H");
    // On non-mac platforms Mod+H = Ctrl+H isn't a reserved key; kept as-is and doesn't trigger clearing.
    const windows = normalizeShortcutSettings({ find: "Mod+H", formatSql: "Mod+F" }, "Win32");
    expect(windows.find).toBe("Mod+H");
    expect(windows.formatSql).toBe("Mod+F");
  });

  describe("findCrossScopeShortcutConflicts", () => {
    it("reports the intentional cross-scope overlaps in the defaults", () => {
      // The default config does contain cross-scope duplicate keys by design; the settings UI shows them as "warnings",
      // and normalizeShortcutSettings' occupancy check deliberately ignores them.
      const conflicts = findCrossScopeShortcutConflicts(DEFAULT_SHORTCUT_SETTINGS);
      expect(conflicts.find).toContain("focusSearch");
      expect(conflicts.focusSearch).toContain("find");
      expect(conflicts.acceptCompletion).toContain("toggleTranspose");
      expect(conflicts.explainSql).toContain("editSidebarConnection");
      // Shift+Mod+D and Mod+Shift+D are the same key after formatShortcut normalization.
      expect(conflicts.viewTableDdl).toContain("editTableStructure");
    });

    it("never reports same-scope duplicates (those are blocking conflicts)", () => {
      // Changing uppercaseSelection to Mod+A only duplicates selectAll in the same scope;
      // cross-scope warnings shouldn't list it, since that's findShortcutConflict's job.
      const shortcuts = normalizeShortcutSettings({ uppercaseSelection: "Mod+A" });
      expect(findShortcutConflict("uppercaseSelection", shortcuts.uppercaseSelection, shortcuts)).toBe("selectAll");
      expect(findCrossScopeShortcutConflicts(shortcuts).uppercaseSelection).toBeUndefined();
    });

    it("ignores unbound shortcuts", () => {
      const shortcuts = normalizeShortcutSettings({ find: "", focusSearch: "" });
      expect(shortcuts.find).toBe("");
      expect(shortcuts.focusSearch).toBe("");
      const conflicts = findCrossScopeShortcutConflicts(shortcuts);
      expect(conflicts.find).toBeUndefined();
      expect(conflicts.focusSearch).toBeUndefined();
      // goToColumn is unbound by default and isn't compared.
      expect(conflicts.goToColumn).toBeUndefined();
    });

    it("resolves platform-dependent keys before comparing", () => {
      // On Win32 Mod+F expands to Ctrl+F, so both sides are still the same key and the warning still holds;
      // uncustomized combos aren't misjudged either.
      const windows = findCrossScopeShortcutConflicts(normalizeShortcutSettings(undefined, "Win32"), "Win32");
      expect(windows.find).toContain("focusSearch");
      const mac = findCrossScopeShortcutConflicts(normalizeShortcutSettings(undefined, "MacIntel"), "MacIntel");
      expect(mac.find).toContain("focusSearch");
    });

    it("does not mutate the settings it inspects", () => {
      const shortcuts = normalizeShortcutSettings({ duplicateLine: "Mod+Alt+K" });
      const before = { ...shortcuts };
      findCrossScopeShortcutConflicts(shortcuts);
      expect(shortcuts).toEqual(before);
    });
  });

  describe("filterShortcutConflictsByVisibleIds", () => {
    it("keeps a conflict whose partner row is filtered out (detection stays global)", () => {
      // find (editor) <-> focusSearch (global) share a key across scopes by default; when search leaves only the find
      // row, this overlap still counts toward the badge: the other row being filtered out doesn't make the conflict go away.
      const conflicts = findCrossScopeShortcutConflicts(DEFAULT_SHORTCUT_SETTINGS);
      const filtered = filterShortcutConflictsByVisibleIds(conflicts, new Set<ShortcutActionId>(["find"]));
      expect(filtered.find).toContain("focusSearch");
      expect(filtered.focusSearch).toContain("find");
      expect(Object.keys(filtered)).not.toContain("explainSql");
    });

    it("handles the L1 same-scope shape and the empty visible set", () => {
      const seeded = normalizeShortcutSettings({ explainSql: DEFAULT_SHORTCUT_SETTINGS.formatSql });
      const l1: Partial<Record<ShortcutActionId, ShortcutActionId>> = {};
      for (const definition of SHORTCUT_DEFINITIONS) {
        const conflict = findShortcutConflict(definition.id, seeded[definition.id], seeded);
        if (conflict) l1[definition.id] = conflict;
      }
      expect(Object.keys(l1).sort()).toEqual(["explainSql", "formatSql"]);
      // Keeping only one side of a conflict keeps the whole group; when the visible set is unrelated to conflicts or empty, return an empty map.
      expect(filterShortcutConflictsByVisibleIds(l1, new Set<ShortcutActionId>(["explainSql"]))).toEqual(l1);
      expect(filterShortcutConflictsByVisibleIds(l1, new Set<ShortcutActionId>(["goToColumn"]))).toEqual({});
      expect(filterShortcutConflictsByVisibleIds(l1, new Set())).toEqual({});
    });
  });

  describe("gotoLine", () => {
    it("resolves the platform default and maps it to the CodeMirror key", () => {
      // On macOS ⌃G is assigned to "select next occurrence" (JetBrains style), so gotoLine uses
      // ⌘⌥G, which CodeMirror's search keymap already pointed at gotoLine; Windows/Linux use
      // Ctrl+G per VS Code / SSMS convention.
      expect(gotoLineDefaultShortcut("MacIntel")).toBe("Mod+Alt+G");
      expect(gotoLineDefaultShortcut("Win32")).toBe("Mod+G");
      expect(gotoLineDefaultShortcut("Linux x86_64")).toBe("Mod+G");
      expect(shortcutToCodeMirrorKey(gotoLineDefaultShortcut("MacIntel"))).toBe("Mod-Alt-g");
      expect(shortcutToCodeMirrorKey(gotoLineDefaultShortcut("Win32"))).toBe("Mod-g");
    });

    it("registers an editor-scope definition with the settings label", () => {
      expect(SHORTCUT_DEFINITIONS.find((item) => item.id === "gotoLine")).toMatchObject({
        id: "gotoLine",
        labelKey: "settings.shortcutGotoLine",
        scope: "editor",
      });
      expect(DEFAULT_SHORTCUT_SETTINGS.gotoLine).toBe(gotoLineDefaultShortcut());
    });

    it("re-resolves a cloud-synced default from the other platform", () => {
      // Cloud sync carries another platform's defaults over as explicit config; after parsing they must revert to the local platform default.
      expect(normalizeShortcutSettings({ gotoLine: "Mod+Alt+G" }, "Win32").gotoLine).toBe("Mod+G");
      expect(normalizeShortcutSettings({ gotoLine: "Mod+G" }, "MacIntel").gotoLine).toBe("Mod+Alt+G");
      // Combos the user really customized are kept as-is; clearing still means "unbound".
      expect(normalizeShortcutSettings({ gotoLine: "Alt+Mod+Shift+L" }, "Win32").gotoLine).toBe("Alt+Mod+Shift+L");
      expect(normalizeShortcutSettings({ gotoLine: "" }, "Win32").gotoLine).toBe("");
    });

    it("never collides with the same-scope selection-occurrence shortcuts", () => {
      // Non-mac Mod+G expands to Ctrl+G, which happens to equal mac's
      // addNextSelectionOccurrence default; they belong to different platforms and must not be flagged as conflicting.
      for (const platform of ["MacIntel", "Win32", "Linux x86_64"]) {
        const shortcuts = normalizeShortcutSettings(undefined, platform);
        expect(shortcuts.gotoLine).toBe(gotoLineDefaultShortcut(platform));
        expect(findShortcutConflict("gotoLine", shortcuts.gotoLine, shortcuts, platform)).toBeNull();
        expect(findShortcutConflict("addNextSelectionOccurrence", shortcuts.addNextSelectionOccurrence, shortcuts, platform)).toBeNull();
      }
    });
  });

  describe("goToLastEditLocation", () => {
    it("registers an editor-scope definition with a JetBrains-style default", () => {
      expect(SHORTCUT_DEFINITIONS.find((item) => item.id === "goToLastEditLocation")).toMatchObject({
        id: "goToLastEditLocation",
        labelKey: "settings.shortcutGoToLastEditLocation",
        scope: "editor",
        defaultShortcut: "Shift+Mod+Backspace",
      });
      expect(DEFAULT_SHORTCUT_SETTINGS.goToLastEditLocation).toBe("Shift+Mod+Backspace");
    });

    it("maps the default to a CodeMirror key that no default binding uses", () => {
      expect(shortcutToCodeMirrorKey(DEFAULT_SHORTCUT_SETTINGS.goToLastEditLocation)).toBe("Shift-Mod-Backspace");
      expect(formatShortcut(DEFAULT_SHORTCUT_SETTINGS.goToLastEditLocation, "Win32")).toBe("Ctrl+Shift+Backspace");
      // CodeMirror's default keymap only uses Backspace / Mod-Backspace; Shift+Mod+Backspace is free.
      expect(findShortcutConflict("goToLastEditLocation", DEFAULT_SHORTCUT_SETTINGS.goToLastEditLocation, DEFAULT_SHORTCUT_SETTINGS, "Win32")).toBeNull();
      expect(findShortcutConflict("goToLastEditLocation", DEFAULT_SHORTCUT_SETTINGS.goToLastEditLocation, DEFAULT_SHORTCUT_SETTINGS, "MacIntel")).toBeNull();
    });

    it("keeps an explicit clear as unbound", () => {
      expect(normalizeShortcutSettings({ goToLastEditLocation: "" }, "Win32").goToLastEditLocation).toBe("");
    });
  });

  describe("resolveCapturedShortcutEdit", () => {
    // #9881: the settings panel's "Apply" did nothing and "Apply and close" prompted about unsaved changes every time;
    // the root cause was that the captured combo was rewritten by the persistence normalization, so the draft and store value never matched.
    const macDefaults = normalizeShortcutSettings(undefined, "MacIntel");
    const crossPlatformCases: [ShortcutActionId, string][] = [
      ["closeOtherTabs", "Shift+Alt+W"],
      ["navigateTabHistoryBack", "Mod+Alt+ArrowLeft"],
      ["navigateTabHistoryForward", "Mod+Alt+ArrowRight"],
      ["addNextSelectionOccurrence", "Alt+J"],
      ["selectAllSelectionOccurrences", "Ctrl+Alt+Shift+J"],
      ["toggleAiPanel", "Ctrl+Alt+I"],
      ["gotoLine", "Mod+G"],
      ["foldAll", "Shift+Alt+["],
      ["unfoldAll", "Shift+Alt+]"],
    ];

    it("flags combinations that are another platform's default for the same action", () => {
      for (const [actionId, shortcut] of crossPlatformCases) {
        const edit = resolveCapturedShortcutEdit(actionId, shortcut, macDefaults, "MacIntel");

        expect(edit.rejectedByPlatformDefault).toBe(true);
        // The persisted value is the action's local platform default key and must never be written as the draft value
        expect(edit.shortcuts[actionId]).not.toBe(shortcut);
      }
    });

    it("accepts a plain rebind and keeps the draft a fixed point of the persistence normalizer", () => {
      const edit = resolveCapturedShortcutEdit("executeSql", "Shift+Ctrl+U", macDefaults, "MacIntel");

      expect(edit.rejectedByPlatformDefault).toBe(false);
      expect(edit.changed).toBe(true);
      expect(edit.shortcuts.executeSql).toBe("Shift+Ctrl+U");
      // Key invariant: running the draft through persistence normalization again doesn't rewrite it, otherwise "unsaved" never clears
      expect(normalizeShortcutSettings(edit.shortcuts, "MacIntel")).toEqual(edit.shortcuts);
    });

    it("adopts the copyCurrentRow/editTableStructure legacy migration into the draft", () => {
      const draft = normalizeShortcutSettings({ ...macDefaults, copyCurrentRow: "" }, "MacIntel");
      const edit = resolveCapturedShortcutEdit("editTableStructure", "Mod+D", draft, "MacIntel");

      expect(edit.rejectedByPlatformDefault).toBe(false);
      expect(edit.changed).toBe(true);
      expect(edit.shortcuts).toMatchObject({ editTableStructure: "Mod+Shift+D", copyCurrentRow: "Mod+D" });
      expect(normalizeShortcutSettings(edit.shortcuts, "MacIntel")).toEqual(edit.shortcuts);
    });

    it("reports no changes when the user re-presses the current combination", () => {
      const edit = resolveCapturedShortcutEdit("closeOtherTabs", macDefaults.closeOtherTabs, macDefaults, "MacIntel");

      expect(edit.rejectedByPlatformDefault).toBe(false);
      expect(edit.changed).toBe(false);
      expect(edit.shortcuts).toEqual(macDefaults);
    });

    it("still applies the cross-platform rule on Windows for the macOS default literals", () => {
      const windowsDefaults = normalizeShortcutSettings(undefined, "Win32");
      const edit = resolveCapturedShortcutEdit("closeOtherTabs", "Alt+Mod+W", windowsDefaults, "Win32");

      expect(edit.rejectedByPlatformDefault).toBe(true);
      expect(edit.shortcuts.closeOtherTabs).toBe(closeOtherTabsDefaultShortcut("Win32"));
    });
  });

  describe("countShortcutConflictPairs", () => {
    it("counts an unordered pair once even though the map is bidirectional", () => {
      expect(countShortcutConflictPairs({ find: "focusSearch", focusSearch: "find" })).toBe(1);
    });

    it("flattens multi-partner entries", () => {
      expect(countShortcutConflictPairs({ find: ["focusSearch", "formatSql"], formatSql: ["find"] })).toBe(2);
    });

    it("ignores empty entries", () => {
      expect(countShortcutConflictPairs({})).toBe(0);
      expect(countShortcutConflictPairs({ find: "" })).toBe(0);
      expect(countShortcutConflictPairs({ find: [] })).toBe(0);
    });
  });

  describe("modifier double-tap shortcut conflicts", () => {
    const settingsWith = (overrides: Partial<ShortcutSettings>): ShortcutSettings => ({ ...DEFAULT_SHORTCUT_SETTINGS, ...overrides });

    it("treats Mod Mod and Meta Meta as the same double tap on macOS", () => {
      const settings = settingsWith({ globalSearch: "Meta Meta" });
      expect(findShortcutConflict("quickOpen", "Mod Mod", settings, "MacIntel")).toBe("globalSearch");
    });

    it("keeps Mod Mod and Meta Meta distinct on Windows", () => {
      const settings = settingsWith({ globalSearch: "Meta Meta" });
      expect(findShortcutConflict("quickOpen", "Mod Mod", settings, "Win32")).toBeNull();
    });

    it("matches Mod Mod with Ctrl Ctrl on Windows but not on macOS", () => {
      const settings = settingsWith({ globalSearch: "Ctrl Ctrl" });
      expect(findShortcutConflict("quickOpen", "Mod Mod", settings, "Win32")).toBe("globalSearch");
      expect(findShortcutConflict("quickOpen", "Mod Mod", settings, "MacIntel")).toBeNull();
    });

    it("never conflicts a double tap with a chord shortcut", () => {
      const settings = settingsWith({ globalSearch: "Mod+Alt+F" });
      expect(findShortcutConflict("quickOpen", "Alt Alt", settings, "Win32")).toBeNull();
    });
  });
});

describe("normalized shortcut table cache", () => {
  const platform = "Win32";

  it("returns a fresh, mutable copy on every call", () => {
    const first = normalizeShortcutSettings({}, platform);
    first.executeSql = "Mod+Alt+Shift+9";
    expect(normalizeShortcutSettings({}, platform).executeSql).not.toBe("Mod+Alt+Shift+9");
  });

  it("follows in-place edits of the same settings object", () => {
    const settings: Partial<ShortcutSettings> = { executeSql: "Mod+Alt+7" };
    expect(readNormalizedShortcutSettings(settings, platform).executeSql).toBe("Mod+Alt+7");
    settings.executeSql = "Mod+Alt+8";
    expect(readNormalizedShortcutSettings(settings, platform).executeSql).toBe("Mod+Alt+8");
    delete settings.executeSql;
    expect(readNormalizedShortcutSettings(settings, platform).executeSql).toBe(normalizeShortcutSettings({}, platform).executeSql);
  });

  it("keeps platform-specific results apart", () => {
    const settings: Partial<ShortcutSettings> = {};
    const win = readNormalizedShortcutSettings(settings, "Win32");
    const mac = readNormalizedShortcutSettings(settings, "MacIntel");
    expect(win).toEqual(normalizeShortcutSettings(settings, "Win32"));
    expect(mac).toEqual(normalizeShortcutSettings(settings, "MacIntel"));
  });

  it("shares one frozen table between read-only callers", () => {
    const settings: Partial<ShortcutSettings> = { executeSql: "Mod+Alt+6" };
    const shared = readNormalizedShortcutSettings(settings, platform);
    expect(readNormalizedShortcutSettings({ ...settings }, platform)).toBe(shared);
    expect(Object.isFrozen(shared)).toBe(true);
  });

  it("treats non-string configured values as unset", () => {
    const withBogus = { executeSql: 42 } as unknown as Partial<ShortcutSettings>;
    expect(normalizeShortcutSettings(withBogus, platform)).toEqual(normalizeShortcutSettings({}, platform));
  });
});
