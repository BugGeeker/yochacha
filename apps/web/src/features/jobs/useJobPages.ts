import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from "vue";
import {
  listImports,
  listJobs,
  type Jobs,
  type PendingBatch,
  type BatchSummary,
} from "@yochacha/api-client";
import { useDiscardReview } from "./useDiscardReview";
import { locale } from "../../locale";
import { useAction } from "../../shared/useAction";

export const tabs = ["当前任务", "待补传", "历史记录"] as const;
type Tab = (typeof tabs)[number];
export const size = 20;

export function useJobPages(
  props: { pulse: number; status: { fnosImport?: boolean } },
  refresh: () => void,
  initialTab: Tab = "当前任务",
) {
  const { busy, error, run, submit, submitting } = useAction();
  const controller = new AbortController();
  const { signal } = controller;
  onUnmounted(() => controller.abort());
  const tab = ref<Tab>(initialTab),
    batch = shallowRef<BatchSummary>(),
    data = shallowRef<Jobs>();
  const open = shallowRef<PendingBatch>(),
    count = ref(0),
    index = ref(0);
  const offset = ref(0),
    filtered = ref(false);
  const { confirming, requestReview } = useDiscardReview();
  const scroller = ref<HTMLElement>();
  const overview = computed(() => tab.value === "当前任务" && !batch.value);
  const total = computed(() =>
    tab.value === "待补传"
      ? (open.value?.remaining ?? 0)
      : ((filtered.value ? data.value?.notices : data.value?.total) ?? 0),
  );
  let parentOffset = 0;
  async function imports(at: number, missing: number): Promise<void> {
    const result = await listImports(
      { query: { offset: at, missing_offset: missing } },
      signal,
    );
    const item = result.items[0];
    if (at && !item) return imports(0, 0);
    if (missing && (!item?.missing.length || item.id !== open.value?.id))
      return imports(at, 0);
    index.value = at;
    open.value = item;
    count.value = result.total;
    if (tab.value === "待补传") offset.value = missing;
  }
  async function load(at = offset.value): Promise<void> {
    if (signal.aborted) return;
    if (tab.value === "待补传") return imports(index.value, at);
    const language = locale.value;
    const result = await listJobs(
      {
        query: {
          offset: at,
          limit: size,
          grouped: overview.value,
          separate_fnos: overview.value && props.status.fnosImport,
          batch: batch.value?.id,
          history: tab.value === "历史记录",
          notices: filtered.value,
        },
      },
      signal,
    );
    if (language !== locale.value) return;
    if (!result.items.length && !result.groups.length) {
      if (at) return load(0);
      if (batch.value) {
        batch.value = undefined;
        return load(parentOffset);
      }
    }
    count.value = result.incomplete;
    offset.value = at;
    data.value = result;
  }
  function navigate(
    next: Tab,
    start = 0,
    group?: BatchSummary,
    notices = false,
    at = 0,
  ) {
    void run(async () => {
      if (group && overview.value) parentOffset = offset.value;
      tab.value = next;
      batch.value = group;
      filtered.value = notices;
      if (next === "待补传") {
        if (index.value !== at) open.value = undefined;
        index.value = at;
      }
      data.value = undefined;
      offset.value = start;
      scroller.value?.scrollTo(0, 0);
      await load(start);
    });
  }
  function back() {
    navigate("当前任务", parentOffset);
  }
  function page(start: number) {
    navigate(tab.value, start, batch.value, filtered.value, index.value);
  }
  function reload() {
    void run(async () => {
      await load();
    });
  }
  onMounted(reload);
  // The rolling rate and ETA change even when a large encode stays in one
  // stage. Ordinary event-driven refreshes restart this fallback timer.
  watch([overview, data], ([visible, jobs], _, cleanup) => {
    if (!visible || !jobs?.activity?.running) return;
    const timer = window.setInterval(() => {
      if (!document.hidden && !busy.value && !error.value) reload();
    }, 15_000);
    cleanup(() => window.clearInterval(timer));
  });
  let pending = false;
  let languageChanged = false;
  watch(locale, () => {
    if (tab.value === "待补传") return;
    data.value = undefined;
    if (busy.value) languageChanged = true;
    else reload();
  });
  watch(
    () => props.status.fnosImport,
    () => {
      if (overview.value) {
        if (busy.value) pending = true;
        else reload();
      }
    },
  );
  watch(
    () => props.pulse,
    () => {
      if (tab.value !== "当前任务") return;
      if (busy.value || confirming.value) pending = true;
      else void run(() => load());
    },
  );
  watch(busy, (active) => {
    if (!active && languageChanged) {
      languageChanged = pending = false;
      reload();
    } else if (!active && pending) {
      pending = false;
      if (!error.value && tab.value === "当前任务") void run(() => load());
    }
  });
  function finishReview(changed: boolean) {
    confirming.value = undefined;
    if (changed || pending) {
      pending = false;
      reload();
    }
    if (changed) refresh();
  }
  function update(action: () => Promise<unknown>, committed = false) {
    void submit(async () => {
      await action();
      if (signal.aborted) return;
      if (committed) {
        tab.value = "当前任务";
        offset.value = 0;
        open.value = undefined;
      }
      await load();
      refresh();
    });
  }
  return {
    tab,
    batch,
    data,
    open,
    count,
    index,
    offset,
    filtered,
    confirming,
    requestReview,
    finishReview,
    scroller,
    overview,
    total,
    busy,
    submitting,
    error,
    navigate,
    back,
    page,
    reload,
    update,
  };
}
