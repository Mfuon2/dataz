<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { Check, Copy } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import { usePlDebugStore } from "@/stores/plDebugStore";
import { copyToClipboard } from "@/lib/common/clipboard";
import type { PlDebugCursorPreview, PlDebugResultReference } from "@/lib/backend/pl-debug-tauri";
import PlDebugResultValue from "./PlDebugResultValue.vue";

/**
 * OUT parameters and function return value (reported by the agent only **after the target finishes normally**).
 *
 * Deliberately separate from user variables: variables are "what's visible in the current frame now", available at every pause; OUT/return values
 * are "the result of this run", appearing once when the target ends. Mixing them into the variable table would make "program running, no visible
 * variables" contradict the result text.
 *
 * All values are shown exactly as the backend sent them (no quoting/escaping rewrites), with a copy button: monospace + copyable since these
 * run results are what people most want to copy out.
 */
const { t } = useI18n();
const store = usePlDebugStore();
/** Which copy button just ran, so the toolbar can confirm it (`all` for the header one). */
const copied = ref<string | null>(null);
let copiedTimer = 0;

const outParams = computed(() => store.status?.outParams ?? []);
const returnValue = computed(() => store.status?.returnValue ?? null);
const hasOutcome = computed(() => outParams.value.length > 0 || returnValue.value !== null);

interface OutcomeRow {
  key: string;
  name: string;
  mode: string;
  type: string;
  value: string | null;
  state?: string;
  resultRef?: PlDebugResultReference;
  cursorPreview?: PlDebugCursorPreview;
  error?: string;
}

const rows = computed<OutcomeRow[]>(() => {
  const collected: OutcomeRow[] = outParams.value.map((param, index) => ({
    key: `param-${index}-${param.name}`,
    name: param.name,
    mode: param.mode,
    type: param.type,
    value: param.value,
    state: param.state,
    resultRef: param.resultRef,
    cursorPreview: param.cursorPreview,
    error: param.error,
  }));
  const returned = returnValue.value;
  if (returned) {
    collected.push({
      key: "return",
      name: t("plDebug.outcome.returnLabel"),
      // DBMS_DEBUG has no mode for a return value; the column stays readable.
      mode: "RETURN",
      type: returned.type ?? "",
      value: returned.value ?? null,
      state: returned.state,
      resultRef: returned.resultRef,
    });
  }
  return collected;
});

/** One row as a copyable line: `NAME MODE TYPE = value`. */
function rowText(row: OutcomeRow): string {
  const head = [row.name, row.mode, row.type].filter((part) => part !== "").join(" ");
  return `${head} = ${valueText(row)}`;
}

function valueText(row: OutcomeRow): string {
  if (row.cursorPreview) return JSON.stringify(row.cursorPreview);
  if (row.state === "error") return t("plDebug.variables.readError");
  if (row.state === "not_open") return t("plDebug.outcome.cursorNotOpen");
  if (row.state === "partial") return t("plDebug.results.partial");
  if (["pending", "unavailable", "unknown"].includes(row.state ?? "")) return t("plDebug.variables.unread");
  if (row.value === null) return "SQL NULL";
  return row.value === "" ? t("plDebug.variables.emptyString") : row.value;
}

async function copy(key: string, text: string) {
  if (!text) return;
  await copyToClipboard(text);
  copied.value = key;
  clearTimeout(copiedTimer);
  copiedTimer = window.setTimeout(() => {
    copied.value = null;
  }, 1500);
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <div class="flex items-center gap-2 border-b px-2 py-1">
      <span class="text-xs font-medium">{{ t("plDebug.outcome.title") }}</span>
      <Button variant="ghost" size="sm" class="ml-auto h-6 w-6 p-0" :disabled="!hasOutcome || rows.some((row) => row.resultRef)" :title="t('plDebug.outcome.copyAll')" @click="copy('all', rows.map(rowText).join('\n'))">
        <Check v-if="copied === 'all'" class="h-3.5 w-3.5" />
        <Copy v-else class="h-3.5 w-3.5" />
      </Button>
    </div>
    <div class="min-h-0 flex-1 overflow-auto">
      <table v-if="hasOutcome" class="w-full text-xs">
        <thead class="sticky top-0 bg-background">
          <tr class="text-left text-muted-foreground">
            <th class="px-2 py-1 font-normal">{{ t("plDebug.outcome.name") }}</th>
            <th class="w-20 px-2 py-1 font-normal">{{ t("plDebug.outcome.mode") }}</th>
            <th class="w-32 px-2 py-1 font-normal">{{ t("plDebug.outcome.type") }}</th>
            <th class="px-2 py-1 font-normal">{{ t("plDebug.outcome.value") }}</th>
            <th class="w-10 px-2 py-1 font-normal"></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in rows" :key="row.key" class="border-t">
            <td class="px-2 py-1 align-top font-mono">{{ row.name }}</td>
            <td class="px-2 py-1 align-top">{{ row.mode }}</td>
            <td class="px-2 py-1 align-top font-mono text-muted-foreground">{{ row.type || "—" }}</td>
            <td class="whitespace-pre-wrap break-all px-2 py-1 align-top font-mono">
              <PlDebugResultValue v-if="row.resultRef && store.sessionRef && store.publicSnapshot" :result="row.resultRef" :session="store.sessionRef" :generation="store.publicSnapshot.generation" :name="row.name" />
              <div v-else-if="row.cursorPreview" class="space-y-1 whitespace-normal break-normal">
                <p v-if="row.error" class="text-destructive" :title="row.error">{{ t("plDebug.variables.readError") }}</p>
                <p v-else-if="!row.cursorPreview.complete" class="text-amber-600 dark:text-amber-400">{{ t("plDebug.results.partial") }}</p>
                <div v-if="row.cursorPreview.rows.length" class="max-h-48 max-w-[65vw] overflow-auto rounded border">
                  <table class="w-full whitespace-nowrap text-left text-xs" :aria-label="row.name">
                    <thead class="sticky top-0 bg-muted">
                      <tr>
                        <th v-for="(column, index) in row.cursorPreview.columns" :key="index" scope="col" class="border-r px-2 py-1 font-medium last:border-r-0">{{ column }}</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr v-for="(cells, index) in row.cursorPreview.rows" :key="index" class="border-t">
                        <td v-for="(cell, column) in cells" :key="column" class="max-w-72 truncate border-r px-2 py-1 last:border-r-0" :class="cell === null ? 'text-muted-foreground' : ''" :title="cell ?? undefined">{{ cell ?? "NULL" }}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                <p v-else-if="row.cursorPreview.complete" class="text-muted-foreground">{{ t("plDebug.outcome.cursorEmpty") }}</p>
              </div>
              <span v-else :title="row.error">{{ valueText(row) }}</span>
            </td>
            <td class="px-2 py-1 align-top">
              <Button variant="ghost" size="sm" class="h-6 w-6 p-0" :disabled="!!row.resultRef" :title="t('plDebug.outcome.copy')" @click="copy(row.key, rowText(row))">
                <Check v-if="copied === row.key" class="h-3.5 w-3.5" />
                <Copy v-else class="h-3.5 w-3.5" />
              </Button>
            </td>
          </tr>
        </tbody>
      </table>
      <p v-else class="px-2 py-3 text-center text-xs text-muted-foreground">{{ t("plDebug.outcome.empty") }}</p>
    </div>
  </div>
</template>
