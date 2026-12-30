import { ref } from "vue";
import * as api from "@/lib/backend/api";
import type { OracleDatapumpKind, OracleDatapumpProgress, OracleDatapumpRequest } from "@/lib/backend/oracleDatapumpTypes";
import { uuid } from "@/lib/common/utils";

// Data Pump task state (module-level singleton): supports concurrent tasks.
// The dialog can be reset/reopened freely; each running task holds its own progress.

export interface OracleDatapumpTaskState {
  taskId: string;
  connectionId: string;
  database: string;
  kind: OracleDatapumpKind;
  directory: string;
  dumpfile: string;
  progress: OracleDatapumpProgress | null;
  running: boolean;
  error: string | null;
}

const tasks = ref<OracleDatapumpTaskState[]>([]);
// Which task the dialog should show (set by a pill click; a new configuration sets null = new task).
const activeTaskId = ref<string | null>(null);
// Which page the dialog should show.
const viewMode = ref<"configure" | "result">("configure");
// Dialog state (lets the persistent pill hide the task being shown while the dialog is open and not minimized).
const dialogOpen = ref(false);
const dialogMinimized = ref(false);

export function useOracleDatapumpTask() {
  function begin(request: Omit<OracleDatapumpRequest, "taskId">): void {
    const taskId = uuid();
    const task: OracleDatapumpTaskState = {
      taskId,
      connectionId: request.connectionId,
      database: request.database,
      kind: request.kind,
      directory: request.directory,
      dumpfile: request.dumpfile,
      progress: null,
      running: true,
      error: null,
    };
    tasks.value.push(task);
    activeTaskId.value = taskId;
    void api
      .startOracleDatapump({ ...request, taskId }, (value) => {
        const t = tasks.value.find((t) => t.taskId === taskId);
        if (t) t.progress = value;
      })
      .then((progress) => {
        const t = tasks.value.find((t) => t.taskId === taskId);
        if (!t) return;
        t.progress = progress;
        t.running = false;
        // Pills never close automatically: on success, failure or cancel the user closes them.
      })
      .catch((cause) => {
        const t = tasks.value.find((t) => t.taskId === taskId);
        if (!t) return;
        t.running = false;
        t.error = String(cause instanceof Error ? cause.message : cause);
      });
  }

  async function cancel(taskId: string): Promise<void> {
    await api.cancelOracleDatapump(taskId);
  }

  function dismiss(taskId: string): void {
    tasks.value = tasks.value.filter((t) => t.taskId !== taskId);
    if (activeTaskId.value === taskId) activeTaskId.value = null;
  }

  function focusTask(taskId: string | null): void {
    activeTaskId.value = taskId;
    viewMode.value = taskId ? "result" : "configure";
  }

  function reset(): void {
    tasks.value = [];
    activeTaskId.value = null;
    viewMode.value = "configure";
    dialogOpen.value = false;
    dialogMinimized.value = false;
  }

  function openResult(): void {
    viewMode.value = "result";
  }

  function openConfigure(): void {
    viewMode.value = "configure";
    activeTaskId.value = null;
  }

  return {
    tasks,
    activeTaskId,
    viewMode,
    dialogOpen,
    dialogMinimized,
    begin,
    cancel,
    dismiss,
    reset,
    focusTask,
    openResult,
    openConfigure,
  };
}
