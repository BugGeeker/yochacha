import { computed } from "vue";
import { useRouter, useRoute } from "vue-router";
export type Mode = "collections" | "creators" | "assets" | "shared";
export function useGalleryRoute(user: string) {
  const route = useRoute(),
    router = useRouter();
  const mode = computed<Mode>(() =>
    route.name === "issue" ? "collections" : (route.name as Mode),
  );
  const cid = computed(() => String(route.params.collectionId || ""));
  const pid = computed(() => String(route.params.creatorId || ""));
  const directory = computed(() => mode.value === "creators" && !pid.value);
  const reading = computed(() =>
    cid.value
      ? route.query.view !== "grid"
      : mode.value === "assets" && route.query.view === "read",
  );
  const page = computed(() =>
    [user, route.path, route.query.filter, reading.value].join("/"),
  );
  function close() {
    if (history.state?.overlay && history.state?.back) router.back();
    else
      void router.replace({
        query: { ...route.query, media: undefined, panel: undefined },
        state: { overlay: false },
      });
  }
  function switchView() {
    const view = cid.value
      ? reading.value
        ? "grid"
        : undefined
      : reading.value
        ? undefined
        : "read";
    void router.replace({ query: { ...route.query, view } });
  }
  return {
    route,
    router,
    mode,
    cid,
    pid,
    directory,
    reading,
    page,
    close,
    switchView,
  };
}
