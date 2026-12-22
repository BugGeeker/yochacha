import {
  listBackups,
  downloadBackupUrl,
  type Backups,
} from "@yochacha/api-client";
import { onUnmounted, ref, watch } from "vue";
import { locale } from "../../locale";
import { remaining, message } from "../../shared/format";
import { sampleProgress, type Sample } from "./progress";
export function useBackupTasks(token: () => string | undefined) {
  const ctrl = new AbortController();
  const listing = ref<Backups>({ items: [], archives: [], libraries: [] }),
    warning = ref("");
  let checking = false;
  const rates = ref<Record<string, string>>({});
  let previous = new Map<string, Sample>();
  async function refresh() {
    if (checking || token() === "") return;
    checking = true;
    const language = locale.value;
    try {
      const result = await listBackups({ setupToken: token() }, ctrl.signal);
      if (language !== locale.value) return;
      const next = new Map<string, Sample>();
      const estimates: Record<string, string> = {};
      const time = performance.now();
      for (const t of result.items) {
        if (t.phase !== "packing" || t.done >= t.total) continue;
        const sample = sampleProgress(previous.get(t.id), t.done, time);
        next.set(t.id, sample);
        if (sample.speed)
          estimates[t.id] = remaining(sample.speed, t.total - t.done);
      }
      rates.value = estimates;
      previous = next;
      listing.value = result;
      warning.value = "";
    } catch (e) {
      warning.value = message(e);
    } finally {
      checking = false;
      if (!ctrl.signal.aborted && language !== locale.value) void refresh();
    }
  }
  void refresh();
  watch(locale, () => {
    rates.value = {};
    listing.value.items = [];
    void refresh();
  });
  const interval = setInterval(() => {
    if (
      !document.hidden &&
      listing.value.items.some((t) =>
        [
          "snapshot",
          "packing",
          "maintenance",
          "unpacking",
          "checking",
          "switching",
        ].includes(t.phase),
      )
    )
      void refresh();
  }, 900);
  onUnmounted(() => {
    clearInterval(interval);
    ctrl.abort();
  });
  return { listing, refresh, rates, warning, signal: ctrl.signal };
}
export function download(id: string) {
  const link = document.createElement("a");
  link.href = downloadBackupUrl({ id });
  link.download = id + ".ycb";
  link.click();
}
