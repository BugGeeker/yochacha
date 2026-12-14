import { ref, watch, type Ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { getFilter, saveFilter } from "@yochacha/api-client";
import { message } from "../../shared/format";
export function useFilters(error: Ref<string>) {
  const route = useRoute(),
    router = useRouter();
  const query = ref(""),
    selected = ref<string[]>([]),
    include = ref(false);
  let changing = false,
    searchSeq = 0;
  let searchTimer = 0;
  async function readSearch(isCurrent: () => boolean) {
    const key = route.query.filter;
    const state =
      typeof key === "string" && /^[a-f0-9-]{36}$/.test(key)
        ? await getFilter({ key })
        : null;
    if (!isCurrent()) return;
    changing = true;
    query.value = state?.query ?? "";
    selected.value = state?.selected ?? [];
    include.value = state?.include ?? false;
    changing = false;
  }
  watch(
    [query, selected, include],
    () => {
      if (changing) return;
      const revision = ++searchSeq;
      clearTimeout(searchTimer);
      searchTimer = window.setTimeout(async () => {
        try {
          const state = {
            query: query.value,
            selected: selected.value,
            include: include.value,
          };
          const filter =
            state.query || state.selected.length || state.include
              ? (await saveFilter({ body: state })).id
              : undefined;
          if (revision === searchSeq)
            await router.replace({
              query: { ...route.query, filter, media: undefined },
            });
        } catch (e) {
          if (revision === searchSeq) error.value = message(e);
        }
      }, 220);
    },
    { deep: true, flush: "sync" },
  );

  function cancelSearch() {
    searchSeq++;
    clearTimeout(searchTimer);
  }
  return { query, selected, include, cancelSearch, readSearch };
}
