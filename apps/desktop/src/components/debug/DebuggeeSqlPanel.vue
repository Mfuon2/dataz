<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { Play } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { usePlDebugStore } from "@/stores/plDebugStore";

/**
 * SQL console inside the debug session (PL/SQL Developer's "execute in debug session").
 *
 * Statements run in the **debuggee session** (the agent uses `DBMS_DEBUG.EXECUTE`), so they see that
 * session's uncommitted rows and package state — something a normal query connection can't. When the program isn't paused the server
 * refuses, and the reason is shown here verbatim rather than swallowed.
 */
const { t } = useI18n();
const store = usePlDebugStore();
const statement = ref("");
const rows = ref<Array<string | null>>([]);
const errorText = ref<string | null>(null);
const resultState = ref<"limited" | "incomplete" | null>(null);

const canRun = computed(() => store.hasSession && store.terminated !== true && statement.value.trim() !== "" && store.busy !== true);

async function run() {
  if (!canRun.value) return;
  errorText.value = null;
  try {
    const result = await store.executeInDebuggee(statement.value);
    rows.value = result.rows ?? [];
    resultState.value = result.truncated === true ? "limited" : result.complete === false ? "incomplete" : null;
    errorText.value = [result.ok === false ? (result.error ?? t("plDebug.sql.rejected")) : null, result.resultError].filter(Boolean).join("\n") || null;
  } catch (caught) {
    errorText.value = String(caught);
  }
}
</script>

<template>
  <div class="flex h-full flex-col gap-1 p-2">
    <p class="text-[11px] text-muted-foreground">{{ t("plDebug.sql.hint") }}</p>
    <div class="flex items-center gap-1">
      <Input v-model="statement" class="h-6 flex-1 font-mono text-xs" :placeholder="t('plDebug.sql.placeholder')" :disabled="!store.hasSession || store.terminated" @keyup.enter="run" />
      <Button variant="ghost" size="sm" class="h-6 gap-1 px-2 text-xs" :disabled="!canRun" :title="t('plDebug.sql.run')" @click="run">
        <Play class="h-3.5 w-3.5" />
        {{ t("plDebug.sql.run") }}
      </Button>
    </div>
    <p v-if="errorText" role="status" class="whitespace-pre-wrap break-all text-xs text-destructive">{{ errorText }}</p>
    <p v-if="resultState" role="status" class="text-xs text-muted-foreground">{{ t(`plDebug.sql.${resultState}`) }}</p>
    <div class="min-h-0 flex-1 overflow-auto">
      <table v-if="rows.length > 0" class="w-full text-xs">
        <tbody>
          <tr v-for="(row, index) in rows" :key="index" class="border-t">
            <td class="w-10 px-2 py-1 align-top font-mono text-muted-foreground">{{ index + 1 }}</td>
            <td class="whitespace-pre-wrap break-all px-2 py-1 align-top font-mono" :class="row === null ? 'italic text-muted-foreground' : ''">{{ row === null ? "NULL" : row }}</td>
          </tr>
        </tbody>
      </table>
      <p v-else-if="!errorText" class="px-2 py-3 text-center text-xs text-muted-foreground">{{ t("plDebug.sql.empty") }}</p>
    </div>
  </div>
</template>
