import { computed, ref, watch } from "vue";
import { useRouter, useRoute } from "vue-router";
export type Mode =
  "collections" | "creators" | "assets" | "shared" | "favorites";
export function useGalleryRoute(user: string) {
  const route = useRoute(),
    router = useRouter();
  const mode = computed<Mode>(() =>
    route.name === "issue" ? "collections" : (route.name as Mode),
  );
  const cid = computed(() => String(route.params.collectionId || ""));
  const pid = computed(() => String(route.params.creatorId || ""));
  const directory = computed(() => mode.value === "creators" && !pid.value);
  const studioKey = computed(() => {
    const value = route.query.studio;
    return !cid.value &&
      (mode.value === "collections" || mode.value === "creators") &&
      typeof value === "string" &&
      ((value === "none" && !directory.value) || /^[a-f0-9-]{36}$/.test(value))
      ? value
      : "";
  });
  const byStudio = computed(
    () => directory.value && !studioKey.value && route.query.by === "studio",
  );
  const viewKey = "yochacha.view." + user;
  let preferred = "read";
  const entryView = ref(preferred);
  watch(
    [() => route.path, () => route.hash],
    ([path, hash], [previous]) => {
      if (path !== previous) {
        try {
          preferred =
            localStorage.getItem(viewKey) === "grid" ? "grid" : "read";
        } catch {
          // Storage may be disabled. Keep the in-memory preference.
        }
        entryView.value = preferred;
      }
      // Returning to the top clears the anchor but must not exit the reader.
      if (/^#at-[a-f0-9-]{36}$/.test(hash)) entryView.value = "read";
    },
    { immediate: true, flush: "sync" },
  );
  const reading = computed(() => {
    if (!cid.value && mode.value !== "assets") return false;
    if (route.query.view === "grid") return false;
    return route.query.view === "read" || entryView.value === "read";
  });
  const page = computed(() => {
    const key = [user, route.path, route.query.filter, reading.value].join("/");
    if (mode.value === "favorites")
      return [
        key,
        route.query.kind,
        route.query.source,
        route.query.order,
      ].join("/");
    const scope = studioKey.value || (byStudio.value ? "studios" : "");
    return scope ? key + "/" + scope : key;
  });
  function close() {
    if (history.state?.overlay && history.state?.back) router.back();
    else
      void router.replace({
        query: {
          ...route.query,
          media: undefined,
          pdfPage: undefined,
          panel: undefined,
        },
        state: { overlay: false },
      });
  }
  function switchView() {
    const view = reading.value ? "grid" : "read";
    preferred = view;
    try {
      localStorage.setItem(viewKey, view);
    } catch {
      // Switching views still works without persistent storage.
    }
    void router.replace({ query: { ...route.query, view } });
  }
  return {
    route,
    router,
    mode,
    cid,
    pid,
    directory,
    studioKey,
    byStudio,
    reading,
    page,
    close,
    switchView,
  };
}
