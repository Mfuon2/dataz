import { isMacShortcutPlatform, parseShortcutParts, parseShortcutStrokes, shortcutDisplayParts } from "@/lib/editor/shortcutDisplay";
import { isModifierDoubleTapShortcut, matchesModifierDoubleTapShortcut } from "@/lib/editor/modifierDoubleTapShortcut";

export type ShortcutActionId =
  | "executeSql"
  | "executeAllSql"
  | "stepInto"
  | "stepOut"
  | "stepOver"
  | "executeSqlInNewResultTab"
  | "explainSql"
  | "formatSql"
  | "expandSelectStar"
  | "toggleLineComment"
  | "toggleLineCommentAndAdvance"
  | "toggleBlockComment"
  | "saveSql"
  | "acceptCompletion"
  | "triggerCompletion"
  | "previousCompletion"
  | "nextCompletion"
  | "indentMore"
  | "indentLess"
  | "insertLineBelow"
  | "joinLines"
  | "duplicateLine"
  | "deleteLine"
  | "moveLineUp"
  | "moveLineDown"
  | "scrollLineUp"
  | "scrollLineDown"
  | "copyLineUp"
  | "copyLineDown"
  | "undo"
  | "redo"
  | "selectAll"
  | "selectCurrentStatement"
  | "previousStatement"
  | "nextStatement"
  | "statementStart"
  | "toggleBookmark"
  | "nextBookmark"
  | "previousBookmark"
  | "extendSelection"
  | "addNextSelectionOccurrence"
  | "selectAllSelectionOccurrences"
  | "selectLineEnds"
  | "uppercaseSelection"
  | "lowercaseSelection"
  | "toggleCaseSelection"
  | "convertNamingStyle"
  | "convertSelectionToDelimited"
  | "exPasteSqlInCondition"
  | "toggleFold"
  | "foldAll"
  | "unfoldAll"
  | "editCell"
  | "editTableStructure"
  | "copyCurrentRow"
  | "deleteCurrentRow"
  | "focusWhere"
  | "goToColumn"
  | "selectNextGridColumn"
  | "selectPreviousGridColumn"
  | "goToFirstPage"
  | "goToPreviousPage"
  | "goToNextPage"
  | "goToLastPage"
  | "newQuery"
  | "openSettings"
  | "closeTab"
  | "reopenClosedTab"
  | "openRecentTabs"
  | "openRecentTables"
  | "closeOtherTabs"
  | "closeAllTabs"
  | "saveAllTabs"
  | "closeWindow"
  | "focusSearch"
  | "quickOpen"
  | "globalSearch"
  | "openConnectionPicker"
  | "openDatabasePicker"
  | "openSchemaPicker"
  | "toggleAiPanel"
  | "navigateTabHistoryBack"
  | "navigateTabHistoryForward"
  | "tabSwitcher"
  | "switchToPreviousTab"
  | "switchToNextTab"
  | "switchToTab1"
  | "switchToTab2"
  | "switchToTab3"
  | "switchToTab4"
  | "switchToTab5"
  | "switchToTab6"
  | "switchToTab7"
  | "switchToTab8"
  | "switchToTab9"
  | "zoomInUi"
  | "zoomOutUi"
  | "resetUiZoom"
  | "find"
  | "gotoLine"
  | "goToLastEditLocation"
  | "replace"
  | "refreshData"
  | "toggleResultsPane"
  | "focusResultGrid"
  | "focusSqlEditor"
  | "copyActiveResult"
  | "toggleTranspose"
  | "cancelSearch"
  | "toggleSidebar"
  | "toggleZenMode"
  | "copySidebarSelection"
  | "pasteSidebarSelection"
  | "editSidebarConnection"
  | "disconnectSidebarConnection"
  | "disconnectAllActiveConnections"
  | "openDataInNewTab"
  | "viewTableDdl"
  | "editSidebarTableStructure"
  | "createSidebarTable"
  | "createSidebarDatabase"
  | "sendSelectionToAi"
  | "sqlIntentionActions"
  | "commitTransaction"
  | "copyResultColumn1"
  | "copyResultColumn2"
  | "copyResultColumn3"
  | "copyResultColumn4"
  | "copyResultColumn5";

export type ShortcutScope = "global" | "debug" | "editor" | "grid" | "search" | "sidebar";

export interface ShortcutDefinition {
  id: ShortcutActionId;
  labelKey: string;
  scope: ShortcutScope;
  defaultShortcut: string;
  inputKind?: "keyboard" | "modifier-only";
  supportsModifierDoubleTap?: boolean;
}

export type ShortcutSettings = Record<ShortcutActionId, string>;

// Platform-specific default for closeOtherTabs. Windows/Linux avoid Alt+Mod (= Ctrl+Alt, which
// conflicts with AltGr character input on international keyboards) and Ctrl+Shift+W (the browser's
// reserved close-window key, which the web build cannot intercept); Shift+Alt+W has no browser
// conflict (Firefox accesskeys are also Alt+Shift+letter, which is normal app shortcut territory).
// Known trade-off: the Windows Alt+Shift layout switch only fires when pressed and released alone,
// so Alt+Shift+letter still reaches the app; multilingual users who are bothered can rebind it.
// ⌥⌘W on macOS has none of these problems
export function closeOtherTabsDefaultShortcut(platform = globalThis.navigator?.platform || ""): string {
  return isMacShortcutPlatform(platform) ? "Alt+Mod+W" : "Shift+Alt+W";
}

// Platform-specific defaults for selecting occurrences of the same word. On Windows/Linux,
// Ctrl+Mod+G becomes an unreachable Ctrl-Ctrl-G after CodeMirror expands Mod→Ctrl, and Ctrl+G is
// already the editor's find-next (the non-mac expansion of Mod-G), so non-mac platforms use the
// JetBrains-style Alt+J / Ctrl+Alt+Shift+J; macOS keeps Ctrl+G / Ctrl+Cmd+G.
export function selectionOccurrenceDefaultShortcut(actionId: "addNextSelectionOccurrence" | "selectAllSelectionOccurrences", platform = globalThis.navigator?.platform || ""): string {
  if (isMacShortcutPlatform(platform)) {
    return actionId === "addNextSelectionOccurrence" ? "Ctrl+G" : "Ctrl+Mod+G";
  }
  return actionId === "addNextSelectionOccurrence" ? "Alt+J" : "Ctrl+Alt+Shift+J";
}

export function selectLineEndsDefaultShortcut(_platform = globalThis.navigator?.platform || ""): string {
  // VS Code uses Option+Shift+I on macOS; CodeMirror's physical shortcut
  // representation is Alt+Shift+I on every platform.
  return "Alt+Shift+I";
}

export function tabNavigationHistoryDefaultShortcut(direction: "back" | "forward", platform = globalThis.navigator?.platform || ""): string {
  const modifier = isMacShortcutPlatform(platform) ? "Ctrl" : "Mod";
  const key = direction === "back" ? "ArrowLeft" : "ArrowRight";
  return `${modifier}+Alt+${key}`;
}

// Match the shortcut used by VS Code to open its chat sidebar on macOS while
// keeping a reachable, non-conflicting equivalent on Windows/Linux.
export function toggleAiPanelDefaultShortcut(platform = globalThis.navigator?.platform || ""): string {
  return isMacShortcutPlatform(platform) ? "Ctrl+Mod+I" : "Ctrl+Alt+I";
}

// Platform defaults for "Go to line". Windows/Linux use Ctrl+G, matching VS Code / SSMS /
// DataGrip (find-next in the editor still has F3 and Enter in the search panel);
// on macOS Ctrl+G is already "select next occurrence" (JetBrains style), so it keeps
// ⌘⌥G, which CodeMirror's search keymap already maps to gotoLine.
export function gotoLineDefaultShortcut(platform = globalThis.navigator?.platform || ""): string {
  return isMacShortcutPlatform(platform) ? "Mod+Alt+G" : "Mod+G";
}

export function foldAllDefaultShortcut(actionId: "foldAll" | "unfoldAll", platform = globalThis.navigator?.platform || ""): string {
  const key = actionId === "foldAll" ? "[" : "]";
  return `${isMacShortcutPlatform(platform) ? "Ctrl+Alt" : "Shift+Alt"}+${key}`;
}

const PLATFORM_DEFAULT_SHORTCUTS: Partial<Record<ShortcutActionId, ReadonlySet<string>>> = {
  closeOtherTabs: new Set(["Alt+Mod+W", "Shift+Alt+W"]),
  navigateTabHistoryBack: new Set(["Ctrl+Alt+ArrowLeft", "Mod+Alt+ArrowLeft"]),
  navigateTabHistoryForward: new Set(["Ctrl+Alt+ArrowRight", "Mod+Alt+ArrowRight"]),
  addNextSelectionOccurrence: new Set(["Ctrl+G", "Alt+J"]),
  selectAllSelectionOccurrences: new Set(["Ctrl+Mod+G", "Ctrl+Alt+Shift+J"]),
  selectLineEnds: new Set(["Alt+Shift+I"]),
  toggleAiPanel: new Set(["Ctrl+Mod+I", "Ctrl+Alt+I"]),
  gotoLine: new Set(["Mod+G", "Mod+Alt+G"]),
  foldAll: new Set(["Mod+Alt+[", "Ctrl+Alt+[", "Shift+Alt+["]),
  unfoldAll: new Set(["Mod+Alt+]", "Ctrl+Alt+]", "Shift+Alt+]"]),
};
const LEGACY_CLOSE_TAB_DEFAULT = "Meta+W";
const LEGACY_COPY_CURRENT_ROW_DEFAULT = "Mod+D";
const EDIT_TABLE_STRUCTURE_DEFAULT = "Mod+Shift+D";
const TAB_NAVIGATION_HISTORY_ACTIONS: ShortcutActionId[] = ["navigateTabHistoryBack", "navigateTabHistoryForward"];

export const SHORTCUT_DEFINITIONS: ShortcutDefinition[] = [
  { id: "stepInto", labelKey: "plDebug.toolbar.stepIn", scope: "debug", defaultShortcut: "Mod+I" },
  { id: "stepOut", labelKey: "plDebug.toolbar.stepOut", scope: "debug", defaultShortcut: "Mod+O" },
  { id: "stepOver", labelKey: "plDebug.toolbar.stepOver", scope: "debug", defaultShortcut: "Mod+P" },
  {
    id: "scrollLineUp",
    labelKey: "settings.shortcutScrollLineUp",
    scope: "editor",
    defaultShortcut: "Ctrl+ArrowUp",
  },
  {
    id: "scrollLineDown",
    labelKey: "settings.shortcutScrollLineDown",
    scope: "editor",
    defaultShortcut: "Ctrl+ArrowDown",
  },
  {
    id: "executeSql",
    labelKey: "settings.shortcutExecuteSql",
    scope: "editor",
    defaultShortcut: "Mod+Enter",
  },
  {
    id: "executeAllSql",
    labelKey: "settings.shortcutExecuteAllSql",
    scope: "editor",
    defaultShortcut: "Alt+X",
  },
  {
    id: "executeSqlInNewResultTab",
    labelKey: "settings.shortcutExecuteSqlInNewResultTab",
    scope: "editor",
    defaultShortcut: "Mod+\\",
  },
  {
    id: "explainSql",
    labelKey: "toolbar.explainPlan",
    scope: "editor",
    defaultShortcut: "Mod+E",
  },
  {
    id: "formatSql",
    labelKey: "settings.shortcutFormatSql",
    scope: "editor",
    defaultShortcut: "Shift+Mod+F",
  },
  {
    id: "expandSelectStar",
    labelKey: "settings.shortcutExpandSelectStar",
    scope: "editor",
    defaultShortcut: "Mod+Shift+X",
  },
  {
    id: "toggleLineComment",
    labelKey: "settings.shortcutToggleLineComment",
    scope: "editor",
    defaultShortcut: "Mod+/",
  },
  {
    id: "toggleLineCommentAndAdvance",
    labelKey: "settings.shortcutToggleLineCommentAndAdvance",
    scope: "editor",
    defaultShortcut: "",
  },
  {
    id: "toggleBlockComment",
    labelKey: "settings.shortcutToggleBlockComment",
    scope: "editor",
    defaultShortcut: "Shift+Alt+A",
  },
  {
    id: "saveSql",
    labelKey: "settings.shortcutSaveSql",
    scope: "editor",
    defaultShortcut: "Mod+S",
  },
  {
    id: "acceptCompletion",
    labelKey: "settings.shortcutAcceptCompletion",
    scope: "editor",
    defaultShortcut: "Tab",
  },
  {
    id: "triggerCompletion",
    labelKey: "settings.shortcutTriggerCompletion",
    scope: "editor",
    defaultShortcut: "Alt+/",
  },
  {
    id: "previousCompletion",
    labelKey: "settings.shortcutPreviousCompletion",
    scope: "editor",
    defaultShortcut: "Ctrl+P",
  },
  {
    id: "nextCompletion",
    labelKey: "settings.shortcutNextCompletion",
    scope: "editor",
    defaultShortcut: "Ctrl+N",
  },
  {
    id: "indentMore",
    labelKey: "settings.shortcutIndentMore",
    scope: "editor",
    defaultShortcut: "",
  },
  {
    id: "indentLess",
    labelKey: "settings.shortcutIndentLess",
    scope: "editor",
    defaultShortcut: "Shift+Tab",
  },
  {
    id: "insertLineBelow",
    labelKey: "settings.shortcutInsertLineBelow",
    scope: "editor",
    defaultShortcut: "Shift+Enter",
  },
  {
    id: "joinLines",
    labelKey: "settings.shortcutJoinLines",
    scope: "editor",
    defaultShortcut: "Mod+J",
  },
  {
    id: "duplicateLine",
    labelKey: "settings.shortcutDuplicateLine",
    scope: "editor",
    defaultShortcut: "Mod+D",
  },
  {
    id: "deleteLine",
    labelKey: "settings.shortcutDeleteLine",
    scope: "editor",
    defaultShortcut: "Shift+Mod+K",
  },
  {
    id: "moveLineUp",
    labelKey: "settings.shortcutMoveLineUp",
    scope: "editor",
    defaultShortcut: "Alt+ArrowUp",
  },
  {
    id: "moveLineDown",
    labelKey: "settings.shortcutMoveLineDown",
    scope: "editor",
    defaultShortcut: "Alt+ArrowDown",
  },
  {
    id: "copyLineUp",
    labelKey: "settings.shortcutCopyLineUp",
    scope: "editor",
    defaultShortcut: "Shift+Alt+ArrowUp",
  },
  {
    id: "copyLineDown",
    labelKey: "settings.shortcutCopyLineDown",
    scope: "editor",
    defaultShortcut: "Shift+Alt+ArrowDown",
  },
  {
    id: "undo",
    labelKey: "settings.shortcutUndo",
    scope: "editor",
    defaultShortcut: "Mod+Z",
  },
  {
    id: "redo",
    labelKey: "settings.shortcutRedo",
    scope: "editor",
    defaultShortcut: "Shift+Mod+Z",
  },
  {
    id: "selectAll",
    labelKey: "settings.shortcutSelectAll",
    scope: "editor",
    defaultShortcut: "Mod+A",
  },
  {
    id: "selectCurrentStatement",
    labelKey: "settings.shortcutSelectCurrentStatement",
    scope: "editor",
    defaultShortcut: "Mod+Shift+E",
  },
  {
    id: "previousStatement",
    labelKey: "settings.shortcutPreviousStatement",
    scope: "editor",
    defaultShortcut: "Ctrl+Shift+ArrowUp",
  },
  {
    id: "nextStatement",
    labelKey: "settings.shortcutNextStatement",
    scope: "editor",
    defaultShortcut: "Ctrl+Shift+ArrowDown",
  },
  {
    id: "statementStart",
    labelKey: "settings.shortcutStatementStart",
    scope: "editor",
    defaultShortcut: "Alt+Home",
  },
  {
    id: "toggleBookmark",
    labelKey: "settings.shortcutToggleBookmark",
    scope: "editor",
    defaultShortcut: "Mod+F2",
  },
  {
    id: "nextBookmark",
    labelKey: "settings.shortcutNextBookmark",
    scope: "editor",
    defaultShortcut: "F2",
  },
  {
    id: "previousBookmark",
    labelKey: "settings.shortcutPreviousBookmark",
    scope: "editor",
    defaultShortcut: "Shift+F2",
  },
  {
    id: "extendSelection",
    labelKey: "settings.shortcutExtendSelection",
    scope: "editor",
    defaultShortcut: "Alt+W",
  },
  {
    id: "addNextSelectionOccurrence",
    labelKey: "settings.shortcutAddNextSelectionOccurrence",
    scope: "editor",
    defaultShortcut: "Ctrl+G",
  },
  {
    id: "selectAllSelectionOccurrences",
    labelKey: "settings.shortcutSelectAllSelectionOccurrences",
    scope: "editor",
    defaultShortcut: "Ctrl+Mod+G",
  },
  {
    id: "selectLineEnds",
    labelKey: "settings.shortcutSelectLineEnds",
    scope: "editor",
    defaultShortcut: "Alt+Shift+I",
  },
  {
    id: "uppercaseSelection",
    labelKey: "settings.shortcutUppercaseSelection",
    scope: "editor",
    defaultShortcut: "Shift+Alt+U",
  },
  {
    id: "lowercaseSelection",
    labelKey: "settings.shortcutLowercaseSelection",
    scope: "editor",
    defaultShortcut: "Shift+Alt+L",
  },
  {
    id: "toggleCaseSelection",
    labelKey: "settings.shortcutToggleCaseSelection",
    scope: "editor",
    defaultShortcut: "Mod+Shift+U",
  },
  {
    id: "convertNamingStyle",
    labelKey: "settings.shortcutConvertNamingStyle",
    scope: "editor",
    defaultShortcut: "Shift+Alt+C",
  },
  {
    id: "convertSelectionToDelimited",
    labelKey: "settings.shortcutConvertSelectionToDelimited",
    scope: "editor",
    defaultShortcut: "Mod+Alt+,",
  },
  {
    id: "exPasteSqlInCondition",
    labelKey: "settings.shortcutExPasteSqlInCondition",
    scope: "editor",
    defaultShortcut: "",
  },
  {
    id: "toggleFold",
    labelKey: "settings.shortcutToggleFold",
    scope: "editor",
    defaultShortcut: "Mod+.",
  },
  {
    id: "foldAll",
    labelKey: "settings.shortcutFoldAll",
    scope: "editor",
    defaultShortcut: foldAllDefaultShortcut("foldAll"),
  },
  {
    id: "unfoldAll",
    labelKey: "settings.shortcutUnfoldAll",
    scope: "editor",
    defaultShortcut: foldAllDefaultShortcut("unfoldAll"),
  },
  {
    id: "editCell",
    labelKey: "settings.shortcutEditCell",
    scope: "grid",
    defaultShortcut: "F2",
  },
  {
    id: "editTableStructure",
    labelKey: "settings.shortcutEditTableStructure",
    scope: "grid",
    defaultShortcut: EDIT_TABLE_STRUCTURE_DEFAULT,
  },
  {
    id: "copyCurrentRow",
    labelKey: "settings.shortcutCopyCurrentRow",
    scope: "grid",
    defaultShortcut: LEGACY_COPY_CURRENT_ROW_DEFAULT,
  },
  {
    id: "deleteCurrentRow",
    labelKey: "settings.shortcutDeleteCurrentRow",
    scope: "grid",
    defaultShortcut: "Delete",
  },
  {
    id: "focusWhere",
    labelKey: "settings.shortcutFocusWhere",
    scope: "grid",
    defaultShortcut: "",
  },
  {
    id: "goToColumn",
    labelKey: "settings.shortcutGoToColumn",
    scope: "grid",
    defaultShortcut: "",
  },
  {
    id: "selectNextGridColumn",
    labelKey: "settings.shortcutSelectNextGridColumn",
    scope: "grid",
    defaultShortcut: "",
  },
  {
    id: "selectPreviousGridColumn",
    labelKey: "settings.shortcutSelectPreviousGridColumn",
    scope: "grid",
    defaultShortcut: "",
  },
  {
    id: "goToFirstPage",
    labelKey: "settings.shortcutGoToFirstPage",
    scope: "grid",
    defaultShortcut: "",
  },
  {
    id: "goToPreviousPage",
    labelKey: "settings.shortcutGoToPreviousPage",
    scope: "grid",
    defaultShortcut: "",
  },
  {
    id: "goToNextPage",
    labelKey: "settings.shortcutGoToNextPage",
    scope: "grid",
    defaultShortcut: "",
  },
  {
    id: "goToLastPage",
    labelKey: "settings.shortcutGoToLastPage",
    scope: "grid",
    defaultShortcut: "",
  },
  {
    id: "newQuery",
    labelKey: "settings.shortcutNewQuery",
    scope: "global",
    defaultShortcut: "Mod+T",
  },
  {
    id: "openSettings",
    labelKey: "settings.shortcutOpenSettings",
    scope: "global",
    defaultShortcut: "Mod+,",
  },
  {
    id: "closeTab",
    labelKey: "settings.shortcutCloseTab",
    scope: "global",
    defaultShortcut: "Mod+W",
  },
  {
    id: "reopenClosedTab",
    labelKey: "settings.shortcutReopenClosedTab",
    scope: "global",
    defaultShortcut: "Shift+Mod+T",
  },
  {
    id: "openRecentTabs",
    labelKey: "tabs.recentTabsTitle",
    scope: "global",
    defaultShortcut: "",
  },
  {
    id: "openRecentTables",
    labelKey: "tabs.recentTablesTitle",
    scope: "global",
    defaultShortcut: "",
  },
  {
    id: "closeOtherTabs",
    labelKey: "contextMenu.closeOtherTabs",
    scope: "global",
    defaultShortcut: closeOtherTabsDefaultShortcut(),
  },
  {
    // VS Code's close-all-tabs chord (Cmd/Ctrl+K W) needs chord support the
    // registry doesn't have, so this action ships unbound and stays optional.
    id: "closeAllTabs",
    labelKey: "contextMenu.closeAllTabs",
    scope: "global",
    defaultShortcut: "",
  },
  {
    id: "saveAllTabs",
    labelKey: "contextMenu.saveAllTabs",
    scope: "global",
    defaultShortcut: "",
  },
  {
    id: "closeWindow",
    labelKey: "settings.shortcutCloseWindow",
    scope: "global",
    defaultShortcut: "Shift+Mod+W",
  },
  {
    id: "focusSearch",
    labelKey: "settings.shortcutFocusSearch",
    scope: "global",
    defaultShortcut: "Mod+F",
  },
  {
    id: "quickOpen",
    supportsModifierDoubleTap: true,
    labelKey: "settings.shortcutQuickOpen",
    scope: "global",
    defaultShortcut: "Mod+P",
  },
  {
    id: "globalSearch",
    supportsModifierDoubleTap: true,
    labelKey: "settings.shortcutGlobalSearch",
    scope: "global",
    defaultShortcut: "Mod+Alt+F",
  },
  {
    id: "openConnectionPicker",
    labelKey: "settings.shortcutOpenConnectionPicker",
    scope: "global",
    defaultShortcut: "Mod+Alt+C",
  },
  {
    id: "openDatabasePicker",
    labelKey: "settings.shortcutOpenDatabasePicker",
    scope: "global",
    defaultShortcut: "Mod+Alt+D",
  },
  {
    id: "openSchemaPicker",
    labelKey: "settings.shortcutOpenSchemaPicker",
    scope: "global",
    defaultShortcut: "Mod+Alt+S",
  },
  {
    id: "toggleAiPanel",
    labelKey: "settings.shortcutToggleAiPanel",
    scope: "global",
    defaultShortcut: toggleAiPanelDefaultShortcut(),
  },
  {
    id: "navigateTabHistoryBack",
    labelKey: "settings.shortcutNavigateTabHistoryBack",
    scope: "global",
    defaultShortcut: tabNavigationHistoryDefaultShortcut("back"),
  },
  {
    id: "navigateTabHistoryForward",
    labelKey: "settings.shortcutNavigateTabHistoryForward",
    scope: "global",
    defaultShortcut: tabNavigationHistoryDefaultShortcut("forward"),
  },
  {
    id: "tabSwitcher",
    labelKey: "settings.shortcutTabSwitcher",
    scope: "global",
    defaultShortcut: "Ctrl+Tab",
  },
  {
    id: "switchToPreviousTab",
    labelKey: "settings.shortcutSwitchToPreviousTab",
    scope: "global",
    defaultShortcut: "Shift+Mod+[",
  },
  {
    id: "switchToNextTab",
    labelKey: "settings.shortcutSwitchToNextTab",
    scope: "global",
    defaultShortcut: "Shift+Mod+]",
  },
  {
    id: "switchToTab1",
    labelKey: "settings.shortcutSwitchToTab1",
    scope: "global",
    defaultShortcut: "Mod+1",
  },
  {
    id: "switchToTab2",
    labelKey: "settings.shortcutSwitchToTab2",
    scope: "global",
    defaultShortcut: "Mod+2",
  },
  {
    id: "switchToTab3",
    labelKey: "settings.shortcutSwitchToTab3",
    scope: "global",
    defaultShortcut: "Mod+3",
  },
  {
    id: "switchToTab4",
    labelKey: "settings.shortcutSwitchToTab4",
    scope: "global",
    defaultShortcut: "Mod+4",
  },
  {
    id: "switchToTab5",
    labelKey: "settings.shortcutSwitchToTab5",
    scope: "global",
    defaultShortcut: "Mod+5",
  },
  {
    id: "switchToTab6",
    labelKey: "settings.shortcutSwitchToTab6",
    scope: "global",
    defaultShortcut: "Mod+6",
  },
  {
    id: "switchToTab7",
    labelKey: "settings.shortcutSwitchToTab7",
    scope: "global",
    defaultShortcut: "Mod+7",
  },
  {
    id: "switchToTab8",
    labelKey: "settings.shortcutSwitchToTab8",
    scope: "global",
    defaultShortcut: "Mod+8",
  },
  {
    id: "switchToTab9",
    labelKey: "settings.shortcutSwitchToTab9",
    scope: "global",
    defaultShortcut: "Mod+9",
  },
  {
    id: "zoomInUi",
    labelKey: "settings.shortcutZoomInUi",
    scope: "global",
    defaultShortcut: "Mod+=",
  },
  {
    id: "zoomOutUi",
    labelKey: "settings.shortcutZoomOutUi",
    scope: "global",
    defaultShortcut: "Mod+-",
  },
  {
    id: "resetUiZoom",
    labelKey: "settings.shortcutResetUiZoom",
    scope: "global",
    defaultShortcut: "Mod+0",
  },
  {
    id: "find",
    labelKey: "settings.shortcutFind",
    scope: "editor",
    defaultShortcut: "Mod+F",
  },
  {
    id: "gotoLine",
    labelKey: "settings.shortcutGotoLine",
    scope: "editor",
    defaultShortcut: gotoLineDefaultShortcut(),
  },
  {
    // JetBrains `Ctrl+Shift+Backspace` / VS Code "Go to Last Edit Location".
    // Free on every platform: CodeMirror's default keymap binds `Backspace`,
    // `Mod-Backspace` (macOS: `Alt-Backspace`/`Mod-Backspace`) but not
    // `Shift-Mod-Backspace`.
    id: "goToLastEditLocation",
    labelKey: "settings.shortcutGoToLastEditLocation",
    scope: "editor",
    defaultShortcut: "Shift+Mod+Backspace",
  },
  {
    id: "replace",
    labelKey: "settings.shortcutReplace",
    scope: "editor",
    defaultShortcut: "Mod+R",
  },
  {
    id: "refreshData",
    labelKey: "settings.shortcutRefreshData",
    scope: "global",
    defaultShortcut: "F5",
  },
  {
    id: "commitTransaction",
    labelKey: "settings.shortcutCommitTransaction",
    scope: "global",
    defaultShortcut: "",
  },
  {
    id: "copyResultColumn1",
    labelKey: "settings.shortcutCopyResultColumn1",
    scope: "global",
    defaultShortcut: "",
  },
  {
    id: "copyResultColumn2",
    labelKey: "settings.shortcutCopyResultColumn2",
    scope: "global",
    defaultShortcut: "",
  },
  {
    id: "copyResultColumn3",
    labelKey: "settings.shortcutCopyResultColumn3",
    scope: "global",
    defaultShortcut: "",
  },
  {
    id: "copyResultColumn4",
    labelKey: "settings.shortcutCopyResultColumn4",
    scope: "global",
    defaultShortcut: "",
  },
  {
    id: "copyResultColumn5",
    labelKey: "settings.shortcutCopyResultColumn5",
    scope: "global",
    defaultShortcut: "",
  },
  {
    id: "toggleResultsPane",
    labelKey: "settings.shortcutToggleResultsPane",
    scope: "global",
    defaultShortcut: "",
  },
  {
    id: "focusResultGrid",
    labelKey: "settings.shortcutFocusResultGrid",
    scope: "global",
    defaultShortcut: "",
  },
  {
    id: "focusSqlEditor",
    labelKey: "settings.shortcutFocusSqlEditor",
    scope: "global",
    defaultShortcut: "",
  },
  {
    id: "copyActiveResult",
    labelKey: "settings.shortcutCopyActiveResult",
    scope: "global",
    defaultShortcut: "",
  },
  {
    id: "toggleTranspose",
    labelKey: "settings.shortcutToggleTranspose",
    scope: "grid",
    defaultShortcut: "Tab",
  },
  {
    id: "cancelSearch",
    labelKey: "settings.shortcutCancelSearch",
    scope: "search",
    defaultShortcut: "Escape",
  },
  {
    id: "toggleSidebar",
    labelKey: "settings.shortcutToggleSidebar",
    scope: "global",
    defaultShortcut: "Mod+B",
  },
  {
    id: "toggleZenMode",
    labelKey: "settings.shortcutToggleZenMode",
    scope: "global",
    defaultShortcut: "Shift+Mod+F12",
  },
  {
    id: "disconnectAllActiveConnections",
    labelKey: "sidebar.disconnectAllActiveConnections",
    scope: "global",
    defaultShortcut: "",
  },
  {
    id: "copySidebarSelection",
    labelKey: "settings.shortcutCopySidebarSelection",
    scope: "sidebar",
    defaultShortcut: "Mod+C",
  },
  {
    id: "pasteSidebarSelection",
    labelKey: "settings.shortcutPasteSidebarSelection",
    scope: "sidebar",
    defaultShortcut: "Mod+V",
  },
  {
    id: "editSidebarConnection",
    labelKey: "settings.shortcutEditSidebarConnection",
    scope: "sidebar",
    defaultShortcut: "Mod+E",
  },
  {
    id: "disconnectSidebarConnection",
    labelKey: "settings.shortcutDisconnectSidebarConnection",
    scope: "sidebar",
    defaultShortcut: "Shift+Mod+E",
  },
  {
    id: "openDataInNewTab",
    labelKey: "settings.shortcutOpenDataInNewTab",
    scope: "sidebar",
    defaultShortcut: "Alt",
    inputKind: "modifier-only",
  },
  {
    id: "viewTableDdl",
    labelKey: "settings.shortcutViewTableDdl",
    scope: "sidebar",
    defaultShortcut: "Shift+Mod+D",
  },
  {
    id: "editSidebarTableStructure",
    labelKey: "settings.shortcutEditSidebarTableStructure",
    scope: "sidebar",
    defaultShortcut: "F4",
  },
  {
    id: "createSidebarTable",
    labelKey: "contextMenu.createTable",
    scope: "sidebar",
    defaultShortcut: "Mod+Alt+N",
  },
  {
    id: "createSidebarDatabase",
    labelKey: "contextMenu.createDatabase",
    scope: "sidebar",
    defaultShortcut: "Shift+F4",
  },
  {
    id: "sendSelectionToAi",
    labelKey: "settings.shortcutSendSelectionToAi",
    scope: "editor",
    defaultShortcut: "Mod+Shift+A",
  },
  {
    id: "sqlIntentionActions",
    labelKey: "settings.shortcutSqlIntentionActions",
    scope: "editor",
    defaultShortcut: "Shift+Mod+Enter",
  },
];

export const DEFAULT_SHORTCUT_SETTINGS: ShortcutSettings = Object.fromEntries(SHORTCUT_DEFINITIONS.map((definition) => [definition.id, definition.defaultShortcut])) as ShortcutSettings;

const modifierOnlyShortcuts = new Set(["Alt", "Shift", "Mod", "Ctrl", "Meta"]);

export function normalizeModifierOnlyShortcut(shortcut: string, fallback = ""): string {
  const normalized = shortcut.trim() === "Control" ? "Ctrl" : shortcut.trim();
  if (normalized === "") return "";
  return modifierOnlyShortcuts.has(normalized) ? normalized : fallback;
}

function hasExplicitShortcut(settings: Partial<ShortcutSettings> | undefined, actionId: ShortcutActionId): boolean {
  return !!settings && Object.prototype.hasOwnProperty.call(settings, actionId) && typeof settings[actionId] === "string";
}

function shortcutsUseSameKeys(first: string, second: string, platform = globalThis.navigator?.platform || ""): boolean {
  if (isModifierDoubleTapShortcut(first) || isModifierDoubleTapShortcut(second)) return matchesModifierDoubleTapShortcut(first, second, platform);
  const comparisonKey = (shortcut: string) =>
    formatShortcut(shortcut, platform)
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((stroke) => {
        const parts = stroke.split("+").filter(Boolean);
        if (parts.length <= 1) return stroke.toLowerCase();
        const key = parts.pop()!;
        return [...parts.sort(), key].join("+").toLowerCase();
      })
      .join(" ");
  return !!first && !!second && comparisonKey(first) === comparisonKey(second);
}

function shortcutDefaultForPlatform(definition: ShortcutDefinition, platform: string): string {
  if ((definition.id === "scrollLineUp" || definition.id === "scrollLineDown") && isMacShortcutPlatform(platform)) return definition.defaultShortcut.replace("Ctrl+", "Ctrl+Alt+");
  if (definition.id === "addNextSelectionOccurrence") return selectionOccurrenceDefaultShortcut("addNextSelectionOccurrence", platform);
  if (definition.id === "selectAllSelectionOccurrences") return selectionOccurrenceDefaultShortcut("selectAllSelectionOccurrences", platform);
  if (definition.id === "selectLineEnds") return selectLineEndsDefaultShortcut(platform);
  if (definition.id === "closeOtherTabs") return closeOtherTabsDefaultShortcut(platform);
  if (definition.id === "gotoLine") return gotoLineDefaultShortcut(platform);
  if (definition.id === "navigateTabHistoryBack") return tabNavigationHistoryDefaultShortcut("back", platform);
  if (definition.id === "navigateTabHistoryForward") return tabNavigationHistoryDefaultShortcut("forward", platform);
  if (definition.id === "toggleAiPanel") return toggleAiPanelDefaultShortcut(platform);
  if (definition.id === "foldAll" || definition.id === "unfoldAll") return foldAllDefaultShortcut(definition.id, platform);
  return definition.defaultShortcut;
}

export function needsTabNavigationHistoryShortcutMigration(settings?: Partial<ShortcutSettings>): boolean {
  return !!settings && TAB_NAVIGATION_HISTORY_ACTIONS.some((actionId) => !hasExplicitShortcut(settings, actionId));
}

// Keystroke handlers (editor keydown, global shortcut matching, Tab handling)
// normalize the whole table on every key press, and a full pass re-parses every
// binding. The result is a pure function of the configured string values and the
// platform, so it is cached per distinct table. A lookup compares the configured
// values by index instead of serializing the table: hot paths call this a dozen
// times per keystroke, and building a JSON key (plus copying the result) allocated
// more per key press than everything else in the editor combined.
interface NormalizedShortcutEntry {
  platform: string;
  /** Configured value per SHORTCUT_DEFINITIONS entry, `undefined` when not an explicit string. */
  configured: readonly (string | undefined)[];
  result: Readonly<ShortcutSettings>;
}

const NORMALIZED_SHORTCUT_CACHE_LIMIT = 8;
const normalizedShortcutEntries: NormalizedShortcutEntry[] = [];
// Fast path for the common case of the same (store-owned) settings object arriving again.
const normalizedShortcutEntryByInput = new WeakMap<object, NormalizedShortcutEntry>();

function normalizedShortcutEntryMatches(entry: NormalizedShortcutEntry, settings: Partial<ShortcutSettings> | undefined): boolean {
  for (let index = 0; index < SHORTCUT_DEFINITIONS.length; index += 1) {
    const value = settings?.[SHORTCUT_DEFINITIONS[index].id];
    if ((typeof value === "string" ? value : undefined) !== entry.configured[index]) return false;
  }
  return true;
}

function resolveNormalizedShortcutEntry(settings: Partial<ShortcutSettings> | undefined, platform: string): NormalizedShortcutEntry {
  if (settings) {
    const direct = normalizedShortcutEntryByInput.get(settings);
    if (direct && direct.platform === platform && normalizedShortcutEntryMatches(direct, settings)) return direct;
  }
  for (let index = 0; index < normalizedShortcutEntries.length; index += 1) {
    const entry = normalizedShortcutEntries[index];
    if (entry.platform !== platform || !normalizedShortcutEntryMatches(entry, settings)) continue;
    if (index > 0) {
      normalizedShortcutEntries.splice(index, 1);
      normalizedShortcutEntries.unshift(entry);
    }
    if (settings) normalizedShortcutEntryByInput.set(settings, entry);
    return entry;
  }
  const entry: NormalizedShortcutEntry = {
    platform,
    configured: SHORTCUT_DEFINITIONS.map((definition) => {
      const value = settings?.[definition.id];
      return typeof value === "string" ? value : undefined;
    }),
    result: Object.freeze(computeNormalizedShortcutSettings(settings, platform)),
  };
  normalizedShortcutEntries.unshift(entry);
  if (normalizedShortcutEntries.length > NORMALIZED_SHORTCUT_CACHE_LIMIT) normalizedShortcutEntries.pop();
  if (settings) normalizedShortcutEntryByInput.set(settings, entry);
  return entry;
}

export function normalizeShortcutSettings(settings?: Partial<ShortcutSettings>, platform = globalThis.navigator?.platform || ""): ShortcutSettings {
  return { ...resolveNormalizedShortcutEntry(settings, platform).result };
}

export type ShortcutPreset = "dbx" | "jetbrains" | "eclipse";

export function shortcutSettingsForPreset(preset: ShortcutPreset, platform = globalThis.navigator?.platform || ""): ShortcutSettings {
  if (preset === "jetbrains") {
    const mac = isMacShortcutPlatform(platform);
    return normalizeShortcutSettings(
      {
        formatSql: "Mod+Alt+L",
        gotoLine: mac ? "Mod+L" : "Mod+G",
        deleteLine: mac ? "Mod+Backspace" : "Mod+Y",
        joinLines: mac ? "Ctrl+Shift+J" : "Mod+Shift+J",
      },
      platform,
    );
  }
  if (preset === "eclipse") {
    return normalizeShortcutSettings(
      {
        gotoLine: "Mod+L",
        deleteLine: "Mod+D",
        duplicateLine: "",
        copyLineUp: "Mod+Alt+ArrowUp",
        copyLineDown: "Mod+Alt+ArrowDown",
      },
      platform,
    );
  }
  return normalizeShortcutSettings(undefined, platform);
}

/**
 * Same table as `normalizeShortcutSettings`, without the defensive copy. The returned object is
 * shared and frozen, so it is meant for per-keystroke matching that only reads one or a few actions.
 */
export function readNormalizedShortcutSettings(settings?: Partial<ShortcutSettings>, platform = globalThis.navigator?.platform || ""): Readonly<ShortcutSettings> {
  return resolveNormalizedShortcutEntry(settings, platform).result;
}

function computeNormalizedShortcutSettings(settings: Partial<ShortcutSettings> | undefined, platform: string): ShortcutSettings {
  const reservedKeyRepairedActionIds = new Set<ShortcutActionId>();
  const normalized = Object.fromEntries(
    SHORTCUT_DEFINITIONS.map((definition) => {
      const configuredValue = settings?.[definition.id];
      const platformDefault = shortcutDefaultForPlatform(definition, platform);
      let configured = typeof configuredValue === "string" ? configuredValue : platformDefault;
      // Cloud sync brings over the other platform's defaults as explicit settings. Values in the platform
      // default set count as not customized and are re-resolved for this platform; real user customizations are kept as is
      const platformDefaults = PLATFORM_DEFAULT_SHORTCUTS[definition.id];
      if (platformDefaults?.has(configured)) {
        configured = platformDefault;
      }
      // Meta+W was the old macOS-only default. Treat that exact value as a
      // legacy default so existing Windows/Linux settings adopt Ctrl+W.
      if (definition.id === "closeTab" && configured === LEGACY_CLOSE_TAB_DEFAULT) {
        configured = definition.defaultShortcut;
      }
      const normalized = definition.inputKind === "modifier-only" ? normalizeModifierOnlyShortcut(configured, definition.defaultShortcut) : configured;
      // A macOS reserved key that the user configured explicitly (or cloud sync brought in) would hijack ⌘H
      // again (the settings-level repro of #9068: CodeMirror calls preventDefault on matching bindings, so the
      // AppKit menu's Hide key equivalent never fires). So if the resolved value is reserved, fall back to the
      // action's platform default — not empty — consistent with the cross-platform default fix above.
      if (isReservedShortcut(normalized, platform)) {
        reservedKeyRepairedActionIds.add(definition.id);
        return [definition.id, platformDefault];
      }
      return [definition.id, normalized];
    }),
  ) as ShortcutSettings;

  if (settings?.copyCurrentRow === "" && settings?.editTableStructure === LEGACY_COPY_CURRENT_ROW_DEFAULT) {
    normalized.editTableStructure = EDIT_TABLE_STRUCTURE_DEFAULT;
    normalized.copyCurrentRow = LEGACY_COPY_CURRENT_ROW_DEFAULT;
  }

  // A new action's default key may already be bound by the user to another action in the same scope. Keep the user's binding.
  for (const actionId of [...TAB_NAVIGATION_HISTORY_ACTIONS, "gotoLine", "createSidebarTable", "createSidebarDatabase"] as ShortcutActionId[]) {
    if (hasExplicitShortcut(settings, actionId)) continue;
    const definition = SHORTCUT_DEFINITIONS.find((item) => item.id === actionId);
    if (!definition) continue;
    const defaultShortcut = normalized[actionId];
    const occupiedByExistingAction = SHORTCUT_DEFINITIONS.some((item) => item.id !== actionId && item.scope === definition.scope && hasExplicitShortcut(settings, item.id) && shortcutsUseSameKeys(normalized[item.id], defaultShortcut, platform));
    if (occupiedByExistingAction) normalized[actionId] = "";
  }

  // If the repaired platform default is taken by another action's explicit setting in the same scope, clear it instead of applying it:
  // the default is not the user's choice, and forcing it back would make the action the user deliberately bound unreachable — the runtime
  // keymap runs the first match (in QueryEditor.vue the find binding is registered before formatSql, so
  // when both default to Mod+F, formatSql never runs). Explicit user settings must win;
  // only explicit settings count as occupants (hasExplicitShortcut), defaults "occupying" each other don't count.
  // Same logic as the TAB_NAVIGATION_HISTORY_ACTIONS occupancy check above; clearing doesn't affect the values
  // that the copyCurrentRow/editTableStructure migration and the tab navigation occupancy check above rely on.
  for (const actionId of reservedKeyRepairedActionIds) {
    const definition = SHORTCUT_DEFINITIONS.find((item) => item.id === actionId);
    if (!definition) continue;
    const repairedValue = normalized[actionId];
    const occupiedByExistingAction = SHORTCUT_DEFINITIONS.some((item) => item.id !== actionId && item.scope === definition.scope && hasExplicitShortcut(settings, item.id) && shortcutsUseSameKeys(normalized[item.id], repairedValue, platform));
    if (occupiedByExistingAction) normalized[actionId] = "";
  }

  return normalized;
}

export interface CapturedShortcutEdit {
  /** The full normalized shortcut map: matches what the store persists, so a draft that adopts it never diverges from the saved value. */
  shortcuts: ShortcutSettings;
  /**
   * The combination the user pressed hits the "other platform's default" rule: on save this literal would be replaced by
   * this platform's default, so the combination can never be saved on this platform (see PLATFORM_DEFAULT_SHORTCUTS above).
   */
  rejectedByPlatformDefault: boolean;
  /** Whether normalization changed any row (cross-platform defaults, old defaults and legacy migrations all do). */
  changed: boolean;
}

/**
 * Capture-time normalization: runs the combination the user pressed in the settings panel through the same
 * `normalizeShortcutSettings` used on save, so the draft is always a **fixed point** of the persisted value.
 *
 * The settings panel's "unsaved changes" state is a JSON comparison of the draft with the store value
 * (`editorSettingsDraftChanged`): if the draft holds any value the save path would rewrite, that
 * comparison is always true — "Apply" appears to do nothing and "Apply and close" always shows
 * "Unsaved changes", no matter how often you save (#9881: changing "Close other tabs" to ⇧⌥W,
 * which the cross-platform default rule turned back into ⌥⌘W on save). Callers must adopt `shortcuts`
 * from the result and ask the user to pick another combination when `rejectedByPlatformDefault` is true.
 */
export function resolveCapturedShortcutEdit(actionId: ShortcutActionId, shortcut: string, shortcuts: ShortcutSettings, platform = globalThis.navigator?.platform || ""): CapturedShortcutEdit {
  const next = normalizeShortcutSettings({ ...shortcuts, [actionId]: shortcut }, platform);
  const rejectedByPlatformDefault = next[actionId] !== shortcut && (PLATFORM_DEFAULT_SHORTCUTS[actionId]?.has(shortcut) === true || (actionId === "closeTab" && shortcut === LEGACY_CLOSE_TAB_DEFAULT));
  return {
    shortcuts: next,
    rejectedByPlatformDefault,
    changed: SHORTCUT_DEFINITIONS.some((definition) => next[definition.id] !== shortcuts[definition.id]),
  };
}

export function shortcutToCodeMirrorKey(shortcut: string): string {
  return parseShortcutStrokes(shortcut)
    .map((parts) =>
      parts
        .map((part) => (part.length === 1 ? part.toLowerCase() : part))
        .map((part) => (part === "Plus" ? "+" : part))
        .join("-"),
    )
    .join(" ");
}

export function formatShortcut(shortcut: string, platform = globalThis.navigator?.platform || ""): string {
  const isMac = platform.toLowerCase().includes("mac");
  return shortcutDisplayParts(shortcut, platform)
    .map((part) => {
      if (part === "Mod") return isMac ? "Cmd" : "Ctrl";
      if (part === "Meta") return isMac ? "Cmd" : "Meta";
      if (part === "Plus") return "+";
      return part;
    })
    .join("+");
}

// Shortcuts taken by the system/app menu on macOS (Dataz's own app submenu,
// src-tauri/src/lib.rs):
//   Mod+H      Hide, ⌘H
//   Alt+Mod+H  Hide Others, ⌥⌘H
// In the web view, any binding that calls preventDefault blocks AppKit's menu key
// equivalent — the mechanism behind #9068, where ⌘H opened the replace panel and the app could not hide,
// so the settings layer must exclude these keys from every bindable action.
// ⌘M (Minimize) and ⌘Q (Quit) are deliberately excluded: they are outside the reported issue, and
// adding them would silently unbind existing user settings; extend this set if they need covering later.
export const MACOS_RESERVED_SHORTCUTS: ReadonlySet<string> = new Set(["Mod+H", "Alt+Mod+H"]);

// Canonical comparison form within this module: on the macOS branch (isReservedShortcut already
// short-circuits non-mac platforms) Mod is always ⌘, so Meta/Cmd aliases are written as Mod and then
// resolved to Meta, distinct from Ctrl/Control — canonicalShortcutKey can't be reused, since it expands
// Mod to Ctrl for "Win32" and would mistake ⌃H for ⌘H. Modifiers are sorted and key names lower-cased so
// Alt+Mod+H and Mod+Alt+H normalize to the same string.
function macCanonicalShortcut(shortcut: string): string {
  // The reserved-key check must trim first: settings consumers trim values (createQueryEditorReplaceShortcutHandler
  // etc.), so stray whitespace left when hand-editing the settings JSON must not bypass the reserved-key check.
  const parts = parseShortcutParts(shortcut.replace(/\b(?:Meta|Cmd)\b/g, "Mod").trim());
  if (parts.length === 0) return "";
  const key = parts[parts.length - 1] ?? "";
  const modifiers = parts
    .slice(0, -1)
    .map((modifier) => (modifier === "Mod" ? "Meta" : modifier === "Control" ? "Ctrl" : modifier))
    .sort()
    .join("+");
  return `${modifiers}${modifiers ? "+" : ""}${key}`.toLowerCase();
}

export function isReservedShortcut(shortcut: string, platform = globalThis.navigator?.platform || ""): boolean {
  // macOS only: on Windows/Linux Mod+H expands to Ctrl+H (the normal replace key)
  // and must be kept as is. This short-circuit must run before the comparison below.
  if (!shortcut || !isMacShortcutPlatform(platform)) return false;
  const canonical = macCanonicalShortcut(shortcut);
  for (const reserved of MACOS_RESERVED_SHORTCUTS) {
    if (macCanonicalShortcut(reserved) === canonical) return true;
  }
  return false;
}

export function findShortcutConflict(actionId: ShortcutActionId, shortcut: string, shortcuts: ShortcutSettings, platform = globalThis.navigator?.platform || ""): ShortcutActionId | null {
  if (!shortcut) return null;
  const definition = SHORTCUT_DEFINITIONS.find((item) => item.id === actionId);
  if (!definition) return null;

  const conflict = SHORTCUT_DEFINITIONS.find((item) => item.id !== actionId && item.scope === definition.scope && shortcutsUseSameKeys(shortcuts[item.id], shortcut, platform));
  return conflict?.id ?? null;
}

/**
 * Same key across scopes (**hint only; never used for any repair**).
 *
 * Sharing a combination across scopes is **intentional**: `find` (editor) and
 * `focusSearch` (global) both default to `Mod+F`, and at runtime focus/target routing tells them apart
 * (`App.vue` yields when `defaultPrevented`, and `ContentArea.focusSearch()`
 * routes by focused surface). So this function only **reports** such overlaps, read-only, for the settings UI
 * to show as a "hint"; its result must never be used to rewrite settings — the occupancy check in
 * `normalizeShortcutSettings` deliberately counts only the **same scope** (see the two occupancy passes there);
 * cross-scope overlaps are out of its scope.
 *
 * Duplicates within one scope are **not** returned here (those are blocking conflicts; see `findShortcutConflict`).
 * Unbound (empty) values are not compared. Comparison matches `findShortcutConflict`:
 * `formatShortcut` expands `Mod`, modifiers are sorted, case-insensitive, so
 * `Mod+Shift+D` and `Shift+Mod+D` count as the same key.
 */
export function findCrossScopeShortcutConflicts(shortcuts: ShortcutSettings, platform = globalThis.navigator?.platform || ""): Partial<Record<ShortcutActionId, ShortcutActionId[]>> {
  const conflicts: Partial<Record<ShortcutActionId, ShortcutActionId[]>> = {};
  for (const definition of SHORTCUT_DEFINITIONS) {
    const shortcut = shortcuts[definition.id];
    if (!shortcut) continue;
    const others = SHORTCUT_DEFINITIONS.filter((item) => item.id !== definition.id && item.scope !== definition.scope && shortcutsUseSameKeys(shortcuts[item.id], shortcut, platform)).map((item) => item.id);
    if (others.length > 0) conflicts[definition.id] = others;
  }
  return conflicts;
}

/**
 * Number of distinct duplicate pairs. A row → other mapping counts each pair twice (once each way),
 * while the summary text means "how many duplicate groups", so count unordered pairs.
 *
 * Accepts both the L1 (one other per row) and L2 (several others per row) shapes,
 * so same-scope and cross-scope counts are computed the same way.
 */
export function countShortcutConflictPairs(conflicts: Partial<Record<ShortcutActionId, ShortcutActionId | ShortcutActionId[]>>): number {
  const pairs = new Set<string>();
  for (const [actionId, value] of Object.entries(conflicts)) {
    if (!value) continue;
    for (const other of Array.isArray(value) ? value : [value]) {
      if (!other) continue;
      pairs.add([actionId, other].sort().join("|"));
    }
  }
  return pairs.size;
}

/**
 * Filters the conflict **display** by the rows visible in the current search (detection is unchanged).
 *
 * Detection is always based on all bindings (see the two find* functions above), but the header badge and group summaries must match
 * the list: count only conflicts involving "a visible row or its conflicting row". It's "or" because when the other row is
 * filtered out by the search, the conflict still exists and must not vanish from the count — like the Eclipse/
 * DBeaver Keys preference pages: the filter only affects the view; the conflict model is always global.
 *
 * Accepts both the L1 (one other per row) and L2 (several others per row) shapes, matching
 * `countShortcutConflictPairs`. An empty visible set returns an empty map,
 * so the badge hides naturally when there are no search results.
 */
export function filterShortcutConflictsByVisibleIds<T extends ShortcutActionId | ShortcutActionId[]>(conflicts: Partial<Record<ShortcutActionId, T>>, visibleIds: ReadonlySet<ShortcutActionId>): Partial<Record<ShortcutActionId, T>> {
  if (visibleIds.size === 0) return {};
  const filtered: Partial<Record<ShortcutActionId, T>> = {};
  for (const [actionId, value] of Object.entries(conflicts)) {
    if (!value) continue;
    const others = (Array.isArray(value) ? value : [value]) as ShortcutActionId[];
    if (visibleIds.has(actionId as ShortcutActionId) || others.some((other) => visibleIds.has(other))) {
      filtered[actionId as ShortcutActionId] = value;
    }
  }
  return filtered;
}
