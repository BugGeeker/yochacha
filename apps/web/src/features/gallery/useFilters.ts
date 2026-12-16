import { ref, watch, type Ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { getFilter, saveFilter } from "@yochacha/api-client";
import { message } from "../../shared/format";
export function useFilters(error: Ref<string>) {
  const route = useRoute(),
    router = useRouter();
  const category = ref(""),
    format = ref("");
  const query = ref(""),
    issue = ref(""),
    selected = ref<string[]>([]),
    include = ref(false);
  let changing = false,
    searchSeq = 0;
  let searchTimer = 0;
  let dirty = false;
  let pendingStudio: string | undefined;
  async function readSearch(isCurrent: () => boolean) {
    const revision = searchSeq;
    const key = route.query.filter;
    const state =
      typeof key === "string" && /^[a-f0-9-]{36}$/.test(key)
        ? await getFilter({ key })
        : null;
    if (!isCurrent() || revision !== searchSeq) return;
    changing = true;
    category.value = state?.category ?? "";
    format.value = state?.format ?? "";
    query.value = state?.query ?? "";
    issue.value = state?.issue ? String(state.issue) : "";
    selected.value = state?.selected ?? [];
    include.value = state?.include ?? false;
    changing = false;
  }
  // Studio navigation must include edits that are still waiting for the debounce.
  function schedule(delay: number) {
    const revision = ++searchSeq;
    clearTimeout(searchTimer);
    searchTimer = window.setTimeout(async () => {
      try {
        let filter = route.query.filter;
        if (dirty) {
          const state = {
            query: query.value,
            category: category.value || undefined,
            format: format.value || undefined,
            issue: issue.value ? Number(issue.value) : undefined,
            selected: selected.value,
            include: include.value,
          };
          filter =
            state.category ||
            state.format ||
            state.query ||
            state.issue ||
            state.selected.length ||
            state.include
              ? (await saveFilter({ body: state })).id
              : undefined;
          if (revision !== searchSeq) return;
        }
        const params = { ...route.query, filter, media: undefined };
        if (pendingStudio !== undefined) {
          const studio = pendingStudio || undefined;
          pendingStudio = undefined;
          await router.push({ query: { ...params, studio, by: undefined } });
        } else {
          await router.replace({ query: params });
        }
      } catch (e) {
        if (revision === searchSeq) error.value = message(e);
      }
    }, delay);
  }
  watch(
    [query, category, format, selected, include, issue],
    () => {
      if (changing) return;
      dirty = true;
      schedule(220);
    },
    { deep: true, flush: "sync" },
  );

  function chooseStudio(value: string) {
    pendingStudio = value;
    schedule(0);
  }
  function cancelSearch() {
    searchSeq++;
    dirty = false;
    pendingStudio = undefined;
    clearTimeout(searchTimer);
  }
  return {
    query,
    category,
    format,
    issue,
    selected,
    include,
    chooseStudio,
    cancelSearch,
    readSearch,
  };
}
