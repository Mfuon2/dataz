<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Compartment, EditorState, Prec } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, keymap } from "@codemirror/view";
import { basicSetup } from "codemirror";
import * as langSql from "@codemirror/lang-sql";
import { syntaxTree } from "@codemirror/language";
import { Loader2 } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import { createDbxCodeMirrorSqlDialect } from "@/lib/editor/codemirrorSqlDialect";
import { createSqlFunctionHighlight } from "@/lib/editor/codemirrorSqlFunctionHighlight";
import { createPlDebugEditorExtension, refreshPlDebugEditorEffect } from "@/lib/editor/codemirrorPlDebugEditor";
import { createPlDebugStepKeyBindings, type PlDebugStepCommand } from "@/lib/editor/plDebugStepShortcut";
import { editorFontTheme, loadEditorTheme } from "@/lib/editor/editorThemes";
import { effectiveDatabaseTypeForConnection } from "@/lib/database/jdbcDialect";
import { routineSourceObject } from "@/lib/debug/oracleRoutineEntryLine";
import { loadPlDebugObjectSource } from "@/lib/debug/plDebugSourceAlignment";
import { useTheme } from "@/composables/useTheme";
import { useConnectionStore } from "@/stores/connectionStore";
import { usePlDebugStore, type PlDebugSessionTarget } from "@/stores/plDebugStore";
import { useSettingsStore } from "@/stores/settingsStore";
import * as api from "@/lib/backend/api";
import type { DatabaseType, ObjectSourceKind } from "@/types/database";

/**
 * Read-only source view in the debug tab: the debuggee's source + gutter breakpoints + current line highlight.
 *
 * Source is shown as-is (no formatting, no CREATE OR REPLACE prefix) because
 * DBMS_DEBUG line numbers are the database-side source line numbers, and any rewrite would misplace breakpoints. Package members use
 * the package body source (same as ODC's `getContentFromPL`; package members run on package body line numbers); anonymous blocks
 * use the source submitted in the start request.
 */
const { t } = useI18n();
const store = usePlDebugStore();
const settingsStore = useSettingsStore();
const connectionStore = useConnectionStore();
const { isDark, themePalette } = useTheme();

/** Debug step command → store action; shares command semantics with App.vue's window-level branch. */
const plDebugStepRunners: Record<PlDebugStepCommand, () => void> = {
  stepInto: () => void store.stepIn().catch(() => undefined),
  stepOut: () => void store.stepOut().catch(() => undefined),
  stepOver: () => void store.stepOver().catch(() => undefined),
};

/** Shortcuts can change while a debug session is alive, so step keys live in a reconfigurable compartment. */
const plDebugStepKeymapCompartment = new Compartment();

/**
 * `Prec.highest` is required: `defaultKeymap` in `basicSetup` binds `Mod-i` to
 * `selectParentSyntax`, which would match first at lower precedence (see createPlDebugStepKeyBindings).
 */
function plDebugStepKeymapContent() {
  return Prec.highest(
    keymap.of(
      createPlDebugStepKeyBindings({
        shortcuts: settingsStore.editorSettings.shortcuts,
        // Same availability condition as the toolbar buttons: yield the keys when no session is paused.
        canStep: () => store.hasSession && !store.busy && !store.recoveryRequired && store.publicSnapshot?.state === "paused",
        run: (command) => plDebugStepRunners[command](),
      }),
    ),
  );
}

function plDebugStepKeymapExtension() {
  return plDebugStepKeymapCompartment.of(plDebugStepKeymapContent());
}

const host = ref<HTMLElement | null>(null);
const loadedSource = ref("");
const loading = ref(false);
const loadError = ref<string | null>(null);
let loadToken = 0;
let editorView: EditorView | null = null;
let mountGeneration = 0;

function currentCustomThemeColors() {
  const settings = settingsStore.editorSettings;
  if (settings.theme !== "custom") return settings.customThemeColors;
  const activeTheme = settings.customThemes?.find((theme) => theme.id === settings.activeCustomThemeId) || settings.customThemes?.[0];
  return activeTheme?.colors ?? settings.customThemeColors;
}

function sessionDatabaseType(): DatabaseType | undefined {
  const connectionId = store.connectionId;
  if (!connectionId) return undefined;
  return effectiveDatabaseTypeForConnection(connectionStore.getConfig(connectionId));
}

const nativeSourceContract = computed(() => store.status?.sourceMappingState !== undefined || store.status?.frames?.some((frame) => frame.sourceState !== undefined) === true);
const nativeFrame = computed(() => store.status?.frames?.[store.currentFrame]);
const nativeSource = computed(() => {
  const frame = nativeFrame.value;
  const source = frame?.sourceRef ?? (store.currentFrame === 0 ? store.status?.sourceRef : null);
  if (!source || !source.id || source.sourceRevision <= 0 || source.stopRevision !== store.publicSnapshot?.stopRevision || (!frame && store.status?.sourceMappingState !== "verified") || (frame && (frame.sourceState !== "resolved" || frame.nativeFrameId !== source.nativeFrameId))) return null;
  return source;
});

/** Package members have no ALL_SOURCE row of their own; their body carries the line numbers. */
const sourceRequest = computed<{ name: string; objectType: ObjectSourceKind } | null>(() => {
  if (nativeSourceContract.value) return null;
  const target = store.target;
  if (!target || !store.connectionId) return null;
  if (target.objectType.toUpperCase() === "ANONYMOUS") return null;
  // Shares the object mapping with the object browser's "Set breakpoint (routine entry)" (lib/debug/oracleRoutineEntryLine);
  // two separate copies would drift sooner or later.
  return routineSourceObject({ objectName: target.objectName ?? "", objectType: target.objectType, packageName: target.packageName });
});

/**
 * Read-only view for cross-object step-in (the call stack panel's "View frame source"). It overrides the target source:
 * while set, the source area shows **another object**, a banner names it, and returning to the target clears it.
 */
const frameView = computed(() => (store.hasSession ? store.frameSourceView : null));

const documentText = computed(() => {
  const view = frameView.value;
  if (view) return view.source;
  if (nativeSourceContract.value) return nativeSource.value?.source ?? "";
  const target = store.target;
  if (!target) return "";
  if (target.objectType.toUpperCase() === "ANONYMOUS") return target.source ?? "";
  return loadedSource.value;
});

const statusMessage = computed(() => {
  const view = frameView.value;
  if (view) return view.source.trim() ? "" : (view.error ?? t("plDebug.source.unavailable"));
  if (loadError.value) return loadError.value;
  if (!store.target) return t("plDebug.source.unavailable");
  if (!documentText.value.trim()) return t("plDebug.source.unavailable");
  return "";
});

/**
 * The line to highlight, only while the session is parked inside the object this
 * view shows: stepping into another routine must clear it (ODC's `pl.isActive`).
 */
function programMatchesTarget(program: string, target: PlDebugSessionTarget): boolean {
  if (target.objectType.toUpperCase() === "ANONYMOUS") return true;
  const normalized = program.trim().toUpperCase();
  if (normalized === "") return false;
  const objectName = (target.objectName ?? "").trim().toUpperCase();
  if (objectName === "") return false;
  return normalized === objectName || normalized.endsWith(`.${objectName}`);
}

const activeCurrentLine = computed<number | null>(() => {
  if (!store.hasSession || store.busy || store.recoveryRequired || store.publicSnapshot?.state !== "paused") return null;
  // The frame view highlights exactly the frame the user asked for; the target view
  // only highlights a stop that is inside the object it shows.
  const view = frameView.value;
  if (view) return view.line;
  if (nativeSourceContract.value) return nativeSource.value ? (nativeFrame.value?.line ?? (store.currentFrame === 0 ? store.currentLine : null)) : null;
  const line = store.currentLine;
  const target = store.target;
  if (line === null || !target) return null;
  const program = store.currentProgram;
  if (program !== null && !programMatchesTarget(program, target)) return null;
  return line;
});

// The launcher may leave `loadedSource` from a previous session; the debug tab is
// reused across sessions, so the request identity decides when to reload.
watch(
  () => [sourceRequest.value, store.connectionId, store.database, store.target?.schema] as const,
  async () => {
    const request = sourceRequest.value;
    const connectionId = store.connectionId;
    const database = store.database;
    const token = ++loadToken;
    loadedSource.value = "";
    loadError.value = null;
    loading.value = false;
    if (!request || !connectionId || !database) return;
    const target = store.target;
    loading.value = true;
    try {
      const { source } = await loadPlDebugObjectSource(api.getObjectSource, connectionId, database, target?.schema || database, request.name, request.objectType);
      if (token !== loadToken) return;
      loadedSource.value = source.source ?? "";
    } catch (caught) {
      if (token !== loadToken) return;
      loadError.value = String(caught);
    } finally {
      if (token === loadToken) loading.value = false;
    }
  },
  { immediate: true },
);

/** Pushes the store's breakpoint/current-line snapshot into the live editor. */
function refreshEditorDecorations() {
  if (!editorView) return;
  editorView.dispatch({ effects: refreshPlDebugEditorEffect.of(null) });
}

function destroyEditor() {
  ++mountGeneration;
  editorView?.destroy();
  editorView = null;
}

async function mountEditor() {
  const text = documentText.value;
  const element = host.value;
  if (!text.trim() || !element) {
    destroyEditor();
    return;
  }
  const generation = ++mountGeneration;
  editorView?.destroy();
  editorView = null;
  const settings = settingsStore.editorSettings;
  const databaseType = sessionDatabaseType();
  // Built synchronously: this editor is remounted on every debug step, and the
  // mount must not wait on another lazy import.
  const sqlFunctionHighlight = createSqlFunctionHighlight({ ViewPlugin, Decoration, syntaxTree });
  const theme = await loadEditorTheme(settings.theme, isDark.value ? "dark" : "light", currentCustomThemeColors(), themePalette.value);
  if (generation !== mountGeneration || host.value !== element) return;
  const state = EditorState.create({
    doc: text,
    extensions: [
      plDebugStepKeymapExtension(),
      basicSetup,
      EditorState.readOnly.of(true),
      langSql.sql({ dialect: createDbxCodeMirrorSqlDialect(langSql, "mysql", databaseType) }),
      sqlFunctionHighlight,
      theme,
      editorFontTheme(EditorView, settings.fontSize, settings.fontFamily, { fixedHeight: true, scrollable: true }),
      // Breakpoint/current-line decorations come after the theme so the editor theme can't override the breakpoint dots or line highlight.
      createPlDebugEditorExtension({
        // Do **not** push breakpoints while viewing another object's source: breakpoints are sent as "current debug object + line", and this
        // source is read-only, so a gutter would only let people set breakpoints on the wrong object. The current-line highlight still applies
        // (it's where this frame is paused).
        getSnapshot: () => ({ breakpointLines: frameView.value ? [] : nativeSourceContract.value ? store.nativeBreakpointLines : store.breakpointLines, currentLine: activeCurrentLine.value }),
        isEnabled: () => store.hasSession && store.target !== null && frameView.value === null && (nativeSourceContract.value ? store.canChangeNativeBreakpoints : !store.busy && !store.recoveryRequired && store.publicSnapshot?.state === "paused"),
        toggleBreakpoint: (lineNum: number) => {
          // applyBreakpoints already wrote store.error (shown in the toolbar); just swallow the rejection here.
          void (nativeSourceContract.value ? store.toggleSourceBreakpoint(lineNum) : store.toggleBreakpoint(lineNum)).catch(() => {});
        },
      }),
    ],
  });
  editorView = new EditorView({ state, parent: element });
}

onMounted(() => {
  void mountEditor();
});

// Mount after the DOM shows the container: CodeMirror measures on creation, and
// `v-show` keeps this hidden while the source is still loading.
watch(
  [documentText, isDark],
  () => {
    void mountEditor();
  },
  { flush: "post" },
);

// Breakpoints and the current line are pushed only as decorations: the document itself doesn't change while debugging.
// Subscribe to store.breakpointLines (computed) rather than the breakpoints array itself, otherwise
// applyBreakpoints' push doesn't change the array reference and decorations won't redraw.
watch([() => store.breakpointLines, () => store.nativeBreakpointLines, activeCurrentLine, () => store.currentProgram, () => store.hasSession, () => store.target, frameView], refreshEditorDecorations);

// Shortcut changes in settings apply immediately (same pattern as QueryEditor's runKeymapComp),
// without remounting the editor.
watch(
  () => settingsStore.editorSettings.shortcuts,
  () => {
    if (!editorView) return;
    editorView.dispatch({ effects: plDebugStepKeymapCompartment.reconfigure(plDebugStepKeymapContent()) });
  },
);

onBeforeUnmount(() => {
  destroyEditor();
});
</script>

<template>
  <div class="flex h-full min-h-0 flex-col overflow-hidden">
    <!--
      Cross-object step-in banner: makes clear "this is not the current debug target" and offers a way back to the target.
      The view is read-only (no gutter breakpoints); the object name in the banner is the program reported by the clicked frame.
    -->
    <div v-if="frameView" class="flex items-center gap-2 border-b bg-muted/40 px-2 py-1 text-xs">
      <span class="truncate" :title="`${frameView.owner}.${frameView.name}`">{{ t("plDebug.frameSource.banner", { object: frameView.program, frame: frameView.frameIndex }) }}</span>
      <Button variant="ghost" size="sm" class="ml-auto h-6 shrink-0 px-2 text-xs" @click="store.clearFrameSourceView()">{{ t("plDebug.frameSource.back") }}</Button>
    </div>
    <div v-if="loading" class="flex flex-1 items-center justify-center gap-1.5 text-xs text-muted-foreground">
      <Loader2 class="h-3.5 w-3.5 animate-spin" />
      {{ t("plDebug.source.loading") }}
    </div>
    <div v-else-if="statusMessage" class="flex flex-1 items-center justify-center px-3 text-center text-xs text-muted-foreground">
      {{ statusMessage }}
    </div>
    <div v-show="!loading && !statusMessage" ref="host" class="pl-debug-source-editor min-h-0 flex-1 overflow-hidden"></div>
  </div>
</template>

<style scoped>
.pl-debug-source-editor :deep(.cm-editor),
.pl-debug-source-editor :deep(.cm-scroller) {
  height: 100%;
}
</style>
