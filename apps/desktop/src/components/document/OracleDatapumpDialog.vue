<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ArrowLeft, DatabaseBackup, FolderCog, Loader2, ChevronDown, ChevronUp, Minimize2, Play, Plus, Server, Square, Trash2, X } from "@lucide/vue";
import { Dialog, DialogFooter, DialogHeader, DialogScrollContent, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useConnectionStore } from "@/stores/connectionStore";
import { useOracleDatapumpTask } from "@/composables/useOracleDatapumpTask";
import { connectionIsEffectivelyReadOnly } from "@/lib/database/readOnlyWriteAccess";
import { executeWithProductionContextGuard } from "@/lib/database/productionExecutionGuard";
import { isTauriRuntime } from "@/lib/backend/tauriRuntime";
import * as api from "@/lib/backend/api";
import { translateBackendError } from "@/i18n/backend-errors";

const props = defineProps<{ connectionId: string; database: string; mode: "export" | "import" }>();
const open = defineModel<boolean>("open", { default: false });
const { t } = useI18n();
const connectionStore = useConnectionStore();
const desktop = isTauriRuntime();
const exporting = computed(() => props.mode === "export");
const connection = computed(() => connectionStore.getConfig(props.connectionId));
const readonly = computed(() => !exporting.value && connectionIsEffectivelyReadOnly(connection.value));

const directories = ref<api.OracleDatapumpDirectory[]>([]);
const directoriesFailed = ref(false);
const directoriesError = ref("");
// Management panel: manages DIRECTORY alias objects in the database; never touches the server filesystem.
const manageOpen = ref(false);
const newName = ref("");
const newPath = ref("");
const creatingDir = ref(false);
const droppingName = ref("");
// Error line at the top of the management panel; success uses the global toast (long ORA details don't suit an auto-dismissing toast).
const manageSuccess = ref<string | null>(null);
const manageError = ref<string | null>(null);
const manageErrorExpanded = ref(false);
let manageSuccessTimer = 0;
const directory = ref("");
const dumpfile = ref("");
const logfile = ref("");
const jobMode = ref<"schema" | "table">("schema");
const schemas = ref(props.database);
const tables = ref("");
const remapTo = ref("");
const tableExistsAction = ref("SKIP");
const compression = ref("NONE");

const dpTask = useOracleDatapumpTask();
// Multi-task: dialog binds to activeTask (set when clicking a pill); running hides the top-right close button.
const activeTask = computed(() => dpTask.tasks.value.find((t) => t.taskId === dpTask.activeTaskId.value) ?? null);
const running = computed(() => activeTask.value?.running ?? false);
const progress = computed(() => activeTask.value?.progress ?? null);
const localError = ref("");
const error = computed(() => activeTask.value?.error || localError.value);
const step = computed(() => dpTask.viewMode.value);
const cancelling = ref(false);
const confirming = ref(false);
// Minimized state lives in the composable: the persistent pill component needs to read it.
const minimized = dpTask.dialogMinimized;
let generation = 0;

const tableExistsActionOptions = ["SKIP", "REPLACE", "TRUNCATE", "APPEND"] as const;
const selectedDirectoryPath = computed(() => directories.value.find((item) => item.name === directory.value)?.path);

const canStart = computed(
  () =>
    desktop &&
    !running.value &&
    !confirming.value &&
    !readonly.value &&
    !!directory.value.trim() &&
    !!dumpfile.value.trim() &&
    (jobMode.value === "schema" ? !!schemas.value.trim() : !!tables.value.trim()) &&
    // The target schema is required on import: an empty value silently puts data into the dump's original schema (not the one you right-clicked).
    (exporting.value || !!remapTo.value.trim()),
);

function defaultDumpfile() {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  return `${props.database}-${stamp}.dmp`;
}

function resetConfigure() {
  generation += 1;
  minimized.value = false;
  directories.value = [];
  directoriesFailed.value = false;
  directoriesError.value = "";
  manageOpen.value = false;
  newName.value = "";
  newPath.value = "";
  clearManageFeedback();
  directory.value = "";
  dumpfile.value = defaultDumpfile();
  logfile.value = "";
  jobMode.value = "schema";
  // Export: source schema = the schema you right-clicked (exports itself)
  // Import: source schema = typed in, empty by default (must match the name in the dump); target = the schema you right-clicked (where it goes)
  if (exporting.value) {
    schemas.value = props.database;
  } else {
    schemas.value = "";
    remapTo.value = props.database;
  }
  tables.value = "";
  tableExistsAction.value = "SKIP";
  compression.value = "NONE";
  localError.value = "";
  cancelling.value = false;
  // Opening from the menu always goes to configure (fresh form). Restoring from the pill is handled by the indicator's nextTick
  // focusTask, so don't check activeTaskId here (begin() also sets activeTaskId when starting a task,
  // which would make reopening from the menu land on the old task's result page).
  dpTask.openConfigure();
  void loadDirectories();
}
function cleanup() {
  generation += 1;
  dpTask.dialogOpen.value = false;
  dpTask.dialogMinimized.value = false;
}
onBeforeUnmount(cleanup);
watch([running, () => dpTask.activeTaskId.value], ([isRunning]) => {
  if (!isRunning) cancelling.value = false;
});
watch(
  open,
  (value) => {
    dpTask.dialogOpen.value = value;
    if (value) resetConfigure();
    else cleanup();
  },
  // immediate covers "dialog already open at mount" (AppDialogs' v-if
  // mount always comes with open=true, and tests mount with open=true directly).
  { immediate: true },
);

async function loadDirectories() {
  const current = generation;
  directoriesFailed.value = false;
  try {
    await connectionStore.ensureConnected(props.connectionId);
    if (current !== generation) return;
    directories.value = await api.listOracleDatapumpDirectories(props.connectionId, props.database);
    if (current !== generation) return;
    if (!directories.value.some((item) => item.name === directory.value)) {
      // Prefer the conventional default directory (DATA_PUMP_DIR) when the server has it.
      directory.value = directories.value.find((item) => item.name === "DATA_PUMP_DIR")?.name ?? directories.value[0]?.name ?? "";
    }
  } catch (cause) {
    if (current === generation) {
      directoriesFailed.value = true;
      // Show the tagged backend reason so "list failed" is diagnosable
      // (e.g. agent without datapump_v1) instead of a bare hint.
      directoriesError.value = String(cause instanceof Error ? cause.message : cause);
    }
  }
}

const manageErrorFirstLine = computed(() => manageError.value?.split("\n")[0] ?? "");
const manageErrorRemaining = computed(() => (manageError.value?.split("\n") ?? []).slice(1).join("\n"));
const manageErrorHasDetails = computed(() => (manageError.value?.split("\n").length ?? 0) > 1);

function showManageSuccess(text: string) {
  window.clearTimeout(manageSuccessTimer);
  manageSuccess.value = text;
  manageError.value = null;
  manageSuccessTimer = window.setTimeout(() => {
    manageSuccess.value = null;
  }, 4000);
}

function showManageError(text: string) {
  window.clearTimeout(manageSuccessTimer);
  manageError.value = text;
  manageSuccess.value = null;
  manageErrorExpanded.value = false;
}

function clearManageFeedback() {
  window.clearTimeout(manageSuccessTimer);
  manageSuccess.value = null;
  manageError.value = null;
  manageErrorExpanded.value = false;
}

async function createDirectory() {
  if (!newName.value.trim() || !newPath.value.trim() || creatingDir.value) return;
  creatingDir.value = true;
  clearManageFeedback();
  try {
    await api.createOracleDatapumpDirectory(props.connectionId, props.database, newName.value.trim(), newPath.value.trim());
    showManageSuccess(t("oracleDatapump.directoryCreated", { name: newName.value.trim().toUpperCase() }));
    newName.value = "";
    newPath.value = "";
    await loadDirectories();
  } catch (cause) {
    showManageError(String(cause instanceof Error ? cause.message : cause));
  } finally {
    creatingDir.value = false;
  }
}

async function removeDirectory(name: string) {
  if (droppingName.value || running.value) return;
  if (!window.confirm(t("oracleDatapump.confirmDelete", { name }))) return;
  droppingName.value = name;
  clearManageFeedback();
  try {
    // Deleting is destructive: go through the production-context confirmation.
    const allowed = await executeWithProductionContextGuard({
      connection: connection.value,
      database: props.database,
      source: t("oracleDatapump.importTitle"),
      reviewText: `DROP DIRECTORY ${name}`,
      execute: async () => true,
    });
    if (!allowed) return;
    await api.dropOracleDatapumpDirectory(props.connectionId, props.database, name);
    showManageSuccess(t("oracleDatapump.directoryDropped", { name }));
    if (directory.value === name) directory.value = "";
    await loadDirectories();
  } catch (cause) {
    showManageError(String(cause instanceof Error ? cause.message : cause));
  } finally {
    droppingName.value = "";
  }
}

function parseList(value: string): string[] {
  return value
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

async function start() {
  if (!canStart.value) return;
  confirming.value = true;
  const current = ++generation;
  localError.value = "";
  cancelling.value = false;
  try {
    if (!exporting.value) {
      const allowed = await executeWithProductionContextGuard({
        connection: connection.value,
        database: remapTo.value.trim() || schemas.value.trim() || props.database,
        source: t("oracleDatapump.importTitle"),
        reviewText: `IMPORT ${directory.value.trim()}:${dumpfile.value.trim()}${remapTo.value.trim() ? ` REMAP_SCHEMA=${parseList(schemas.value)[0]}:${remapTo.value.trim()}` : ""} TABLE_EXISTS_ACTION=${tableExistsAction.value}`,
        execute: async () => true,
      });
      if (!allowed || current !== generation || !open.value) return;
    }
    if (current !== generation || !open.value) return;
    dpTask.openResult();
    confirming.value = false;
    await connectionStore.ensureConnected(props.connectionId);
    if (current !== generation) return;
    dpTask.begin({
      connectionId: props.connectionId,
      database: props.database,
      kind: props.mode,
      mode: jobMode.value,
      directory: directory.value.trim(),
      dumpfile: dumpfile.value.trim(),
      logfile: logfile.value.trim() || null,
      schemas: jobMode.value === "schema" ? parseList(schemas.value) : [],
      tables: jobMode.value === "table" ? parseList(tables.value) : [],
      // Don't send REMAP when source = target (a same-name mapping is pointless and Oracle warns).
      remapSchemaFrom: !exporting.value && remapTo.value.trim() && remapTo.value.trim() !== (parseList(schemas.value)[0] || parseList(tables.value)[0]?.split(".")[0] || props.database) ? parseList(schemas.value)[0] || parseList(tables.value)[0]?.split(".")[0] || props.database : null,
      remapSchemaTo: !exporting.value && remapTo.value.trim() && remapTo.value.trim() !== (parseList(schemas.value)[0] || parseList(tables.value)[0]?.split(".")[0] || props.database) ? remapTo.value.trim() : null,
      tableExistsAction: exporting.value ? null : tableExistsAction.value,
      compression: exporting.value && compression.value === "ALL",
    });
  } catch (cause) {
    if (current === generation) localError.value = String(cause instanceof Error ? cause.message : cause);
  } finally {
    confirming.value = false;
  }
}
async function cancel() {
  cancelling.value = true;
  try {
    if (activeTask.value) await dpTask.cancel(activeTask.value.taskId);
  } catch (cause) {
    cancelling.value = false;
    localError.value = String(cause instanceof Error ? cause.message : cause);
  }
}
// Minimize closes the dialog while keeping the active task pill in the bottom-right corner.
function minimize() {
  open.value = false;
}
// Close dismisses a finished active task and closes the dialog.
function close() {
  if (activeTask.value && !activeTask.value.running) {
    dpTask.dismiss(activeTask.value.taskId);
  }
  open.value = false;
}
// Back mirrors close(): the user has already seen the finished task's result
// here, so dismiss it instead of letting it pop up as a pill once the dialog
// shows the configure page again (#16829). resetConfigure() also calls
// openConfigure() on every dialog open, which is why the dismissal must live
// here and not inside the composable — restoring a task from its pill would
// otherwise be dismissed by its own mount.
function backToConfigure() {
  if (activeTask.value && !activeTask.value.running) {
    dpTask.dismiss(activeTask.value.taskId);
  }
  dpTask.openConfigure();
}
// Phase label: Oracle phase number → readable text;
// 100% + still running = post-processing (data is transferred, Oracle is still rebuilding indexes/compiling objects).
const phaseLabel = computed(() => {
  if (!running.value) return "";
  if ((progress.value?.percent ?? 0) >= 100) return t("oracleDatapump.phasePostProcessing");
  const phase = progress.value?.phaseCode;
  if (phase == null) return "";
  const labels: Record<number, string> = {
    1: t("oracleDatapump.phaseDefining"),
    2: t("oracleDatapump.phaseExecuting"),
    3: t("oracleDatapump.phaseFinalizing"),
  };
  return labels[phase] ?? "";
});

const elapsedSeconds = computed(() => (progress.value?.elapsedMs != null ? `${(progress.value.elapsedMs / 1000).toFixed(1)}s` : null));
</script>

<template>
  <Dialog
    :open="open"
    @update:open="
      (value) => {
        if (!value) open = false;
      }
    "
  >
    <DialogScrollContent :show-close-button="false" class="flex max-h-[calc(var(--dbx-viewport-height)-4rem)] min-h-0 flex-col overflow-hidden sm:max-w-[640px]">
      <DialogHeader class="flex shrink-0 flex-row items-center pr-2 pt-1"
        ><DialogTitle class="flex min-w-0 flex-1 items-center gap-2 text-base"><DatabaseBackup class="h-4 w-4" />{{ t(exporting ? "oracleDatapump.exportTitle" : "oracleDatapump.importTitle") }}</DialogTitle>
        <Button v-if="activeTask" variant="ghost" size="icon-sm" :aria-label="t('oracleDatapump.minimize')" :title="t('oracleDatapump.minimize')" @click="minimize">
          <Minimize2 class="h-4 w-4" />
        </Button>
        <Button v-if="!running" variant="ghost" size="icon-sm" :disabled="confirming" :aria-label="t('common.close')" :title="t('common.close')" @click="close"> <X class="h-4 w-4" /> </Button
      ></DialogHeader>
      <div class="min-h-0 flex-1 space-y-4 overflow-y-auto py-3 text-sm">
        <div class="border-b pb-2 font-medium break-all">{{ connection?.name }} / {{ props.database }}</div>
        <div v-if="!desktop" class="text-xs text-amber-600">{{ t("oracleDatapump.desktopOnly") }}</div>
        <div v-if="readonly" class="text-xs text-amber-600">{{ t("oracleDatapump.readonly") }}</div>
        <div class="flex items-start gap-2 text-xs text-muted-foreground">
          <Server class="mt-0.5 h-3.5 w-3.5 shrink-0" /><span>{{ t("oracleDatapump.serverSideHint") }}</span>
        </div>
        <template v-if="step === 'configure'">
          <div class="space-y-1">
            <div class="flex items-center justify-between">
              <Label>{{ t("oracleDatapump.directory") }}</Label>
              <Button variant="ghost" size="sm" :disabled="running" @click="manageOpen = !manageOpen"> <FolderCog />{{ t("oracleDatapump.manage") }} </Button>
            </div>
            <Select v-if="directories.length" v-model="directory" :disabled="running">
              <SelectTrigger class="h-8 w-full"><SelectValue :placeholder="t('oracleDatapump.directoryPlaceholder')" /></SelectTrigger>
              <SelectContent>
                <SelectItem v-for="item in directories" :key="item.name" :value="item.name">
                  <div class="flex flex-col items-start">
                    <span>{{ item.name }}</span>
                    <span v-if="item.path" class="text-xs text-muted-foreground">{{ item.path }}</span>
                  </div>
                </SelectItem>
              </SelectContent>
            </Select>
            <Input v-else v-model="directory" class="h-8" :placeholder="t('oracleDatapump.directoryPlaceholder')" :disabled="running" />
            <p v-if="selectedDirectoryPath" class="break-all text-xs text-muted-foreground">{{ selectedDirectoryPath }}</p>
            <p v-if="directoriesFailed" class="text-xs text-amber-600">
              {{ t("oracleDatapump.directoryListFailed") }}
              <span v-if="directoriesError" class="block break-all text-muted-foreground">{{ directoriesError }}</span>
            </p>
            <p class="text-xs text-muted-foreground">{{ t("oracleDatapump.directoryHint") }}</p>
            <div v-if="manageOpen" class="space-y-2 rounded-md border p-2">
              <p v-if="manageSuccess" class="text-xs text-emerald-600 dark:text-emerald-400">{{ manageSuccess }}</p>
              <div v-if="manageError" class="text-xs">
                <div class="flex items-center gap-1">
                  <span class="min-w-0 flex-1 truncate text-red-500" :title="manageErrorFirstLine">{{ manageErrorFirstLine }}</span>
                  <Button v-if="manageErrorHasDetails" variant="ghost" size="icon-sm" class="h-5 w-5 shrink-0" @click="manageErrorExpanded = !manageErrorExpanded">
                    <ChevronDown v-if="!manageErrorExpanded" class="h-3 w-3" />
                    <ChevronUp v-else class="h-3 w-3" />
                  </Button>
                </div>
                <div v-if="manageErrorExpanded" class="mt-1 max-h-40 overflow-y-auto whitespace-pre-wrap break-words border-l-2 border-red-500/50 pl-2 text-muted-foreground">{{ manageErrorRemaining }}</div>
              </div>
              <p class="text-xs text-muted-foreground">{{ t("oracleDatapump.manageHint") }}</p>
              <div class="max-h-40 space-y-1 overflow-y-auto">
                <div v-for="item in directories" :key="item.name" class="flex items-center gap-2 text-xs">
                  <span class="min-w-0 flex-1 truncate font-medium">{{ item.name }}</span>
                  <span class="min-w-0 flex-1 truncate text-muted-foreground" :title="item.path">{{ item.path }}</span>
                  <Button variant="ghost" size="icon" class="shrink-0" :title="t('oracleDatapump.deleteButton')" :aria-label="t('oracleDatapump.deleteButton')" :disabled="running || !!droppingName" @click="removeDirectory(item.name)">
                    <Trash2 />
                  </Button>
                </div>
                <p v-if="!directories.length" class="text-xs text-muted-foreground">-</p>
              </div>
              <div class="flex gap-2">
                <Input v-model="newName" class="min-w-0 flex-1" :placeholder="t('oracleDatapump.newNamePlaceholder')" :disabled="creatingDir" />
                <Input v-model="newPath" class="min-w-0 flex-1" :placeholder="t('oracleDatapump.newPathPlaceholder')" :disabled="creatingDir" />
                <Button variant="outline" size="sm" class="shrink-0" :disabled="creatingDir || !newName.trim() || !newPath.trim()" @click="createDirectory"> <Plus />{{ t("oracleDatapump.createButton") }} </Button>
              </div>
            </div>
          </div>
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div class="space-y-1">
              <Label>{{ t(exporting ? "oracleDatapump.outputFile" : "oracleDatapump.inputFile") }}</Label>
              <Input v-model="dumpfile" class="h-8" :placeholder="defaultDumpfile()" :disabled="running" />
            </div>
            <div class="space-y-1">
              <Label>{{ t("oracleDatapump.logFile") }}</Label>
              <Input v-model="logfile" class="h-8" :placeholder="t('oracleDatapump.logFilePlaceholder')" :disabled="running" />
            </div>
          </div>
          <div class="space-y-1">
            <Label>{{ t("oracleDatapump.jobMode") }}</Label>
            <Select v-model="jobMode" :disabled="running">
              <SelectTrigger class="h-8 w-44"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="schema">{{ t("oracleDatapump.jobModes.schema") }}</SelectItem>
                <SelectItem value="table">{{ t("oracleDatapump.jobModes.table") }}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div v-if="jobMode === 'schema'" class="space-y-1">
            <Label>{{ t("oracleDatapump.schemas") }}</Label>
            <Input v-model="schemas" class="h-8" :placeholder="exporting ? props.database : t('oracleDatapump.importSourcePlaceholder')" :disabled="running" />
            <p class="text-xs text-muted-foreground">{{ t("oracleDatapump.schemasHint") }}</p>
          </div>
          <div v-else class="space-y-1">
            <Label>{{ t("oracleDatapump.tables") }}</Label>
            <Input v-model="tables" class="h-8" :placeholder="t('oracleDatapump.tablesPlaceholder')" :disabled="running" />
            <p class="text-xs text-muted-foreground">{{ t("oracleDatapump.tablesHint") }}</p>
          </div>
          <div v-if="!exporting" class="space-y-1">
            <Label>{{ t("oracleDatapump.remapTo") }}</Label>
            <Input v-model="remapTo" class="h-8" :placeholder="t('oracleDatapump.remapToPlaceholder')" :disabled="running" />
            <p class="text-xs text-muted-foreground">{{ t("oracleDatapump.remapToHint") }}</p>
          </div>
          <div v-if="!exporting" class="space-y-1">
            <Label>{{ t("oracleDatapump.tableExistsAction") }}</Label>
            <Select v-model="tableExistsAction" :disabled="running">
              <SelectTrigger class="h-8 w-44"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem v-for="action in tableExistsActionOptions" :key="action" :value="action">{{ t(`oracleDatapump.tableExists.${action}`) }}</SelectItem>
              </SelectContent>
            </Select>
            <p class="text-xs text-muted-foreground">{{ t("oracleDatapump.tableExistsHint") }}</p>
          </div>
          <div v-if="exporting" class="space-y-1">
            <Label>{{ t("oracleDatapump.compression") }}</Label>
            <Select v-model="compression" :disabled="running">
              <SelectTrigger class="h-8 w-44"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="NONE">{{ t("oracleDatapump.compressionNone") }}</SelectItem>
                <SelectItem value="ALL">{{ t("oracleDatapump.compressionAll") }}</SelectItem>
              </SelectContent>
            </Select>
            <p class="text-xs text-muted-foreground">{{ t("oracleDatapump.compressionHint") }}</p>
          </div>
        </template>
        <template v-else>
          <div class="flex items-center gap-2 font-medium">
            <Loader2 v-if="running || !progress" class="h-4 w-4 animate-spin" />{{ running ? t("oracleDatapump.running") : progress?.status === "Done" ? t("oracleDatapump.done") : progress?.status === "Cancelled" ? t("oracleDatapump.cancelled") : t("oracleDatapump.failed") }}
          </div>
          <div class="break-all text-xs text-muted-foreground">{{ directory }} / {{ dumpfile }}</div>
          <dl v-if="progress" class="grid grid-cols-2 gap-3 border-y py-3 text-xs">
            <dt>{{ t("oracleDatapump.progress") }}</dt>
            <dd class="text-right tabular-nums">{{ progress.percent != null ? `${Math.round(progress.percent)}%` : "-" }}</dd>
            <template v-if="phaseLabel">
              <dt>{{ t("oracleDatapump.phase") }}</dt>
              <dd class="text-right">{{ phaseLabel }}</dd>
            </template>
            <dt>{{ t("oracleDatapump.jobState") }}</dt>
            <dd class="text-right">{{ progress.jobState || progress.state || "-" }}</dd>
            <dt>{{ t("oracleDatapump.elapsed") }}</dt>
            <dd class="text-right tabular-nums">{{ elapsedSeconds ?? "-" }}</dd>
            <dt>{{ t("oracleDatapump.errors") }}</dt>
            <dd class="text-right tabular-nums">{{ progress.errorCount ?? 0 }}</dd>
          </dl>
          <div v-if="progress?.errorText" class="max-h-40 overflow-y-auto whitespace-pre-wrap break-words border-l-2 border-amber-500 pl-3 text-xs" role="note">{{ progress.errorText }}</div>
        </template>
        <div v-if="error" class="break-words border-l-2 border-destructive pl-3 text-xs text-destructive" role="alert">{{ translateBackendError(t, error) }}</div>
      </div>
      <DialogFooter class="shrink-0"
        ><Button v-if="running" variant="destructive" :disabled="cancelling" @click="cancel"><Square class="mr-1.5 h-4 w-4" />{{ t("oracleDatapump.cancel") }}</Button
        ><Button v-if="step !== 'configure' && !running" variant="outline" :disabled="confirming" @click="backToConfigure"><ArrowLeft class="mr-1.5 h-4 w-4" />{{ t("oracleDatapump.back") }}</Button
        ><Button v-if="step === 'configure'" :disabled="!canStart" @click="start"><Play class="mr-1.5 h-4 w-4" />{{ t(exporting ? "oracleDatapump.startExport" : "oracleDatapump.startImport") }}</Button></DialogFooter
      >
    </DialogScrollContent>
  </Dialog>
</template>
