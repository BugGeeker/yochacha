import {
  listBackups,
  downloadBackupUrl,
  type Backups,
} from "@yochacha/api-client";
import { onUnmounted, ref, watch } from "vue";
import { locale } from "../../locale";
import { remaining, message } from "../../shared/format";
export function useBackupTasks(token: () => string | undefined) {
  const ctrl = new AbortController();
  const listing = ref<Backups>({ items: [], archives: [], libraries: [] }),
    warning = ref("");
  let checking = false;
  const rates = ref<Record<string, string>>({});
  let previous = new Map<
    string,
    { done: number; phase: string; time: number }
  >();
  async function refresh() {
    if (checking || token() === "") return;
    checking = true;
    const language = locale.value;
    try {
      const result = await listBackups({ setupToken: token() }, ctrl.signal);
      if (language !== locale.value) return;
      const next = new Map<
        string,
        { done: number; phase: string; time: number }
      >();
      const time = performance.now();
      for (const t of result.items) {
        const last = previous.get(t.id);
        if (
          t.phase === "packing" &&
          last?.phase === t.phase &&
          t.done > last.done
        ) {
          const speed = ((t.done - last.done) * 1000) / (time - last.time);
          rates.value[t.id] = remaining(speed, t.total - t.done);
        }
        next.set(t.id, { done: t.done, phase: t.phase, time });
      }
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
