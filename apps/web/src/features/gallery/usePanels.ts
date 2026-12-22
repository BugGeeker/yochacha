import { computed, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useDisclosure } from "@yochacha/hooks";
export function usePanels() {
  const route = useRoute(),
    router = useRouter();
  const manage = computed(() =>
    route.query.panel === "security"
      ? "security"
      : route.query.panel === "jobs" || route.query.panel === "fnos-history"
        ? "jobs"
        : undefined,
  );
  function openManage(panel: "jobs" | "settings" | "security") {
    if (panel === "settings") {
      void router.push({ path: "/settings", state: { fromGallery: true } });
      return;
    }
    void router.push({
      query: { ...route.query, panel },
      state: { overlay: true, reading: history.state?.reading ?? null },
    });
  }
  const { open: mobile, toggle, hide } = useDisclosure();
  const { open: filters, toggle: toggleFilters } = useDisclosure();
  const panel = ref<
    "studio" | "creator" | "editor" | "share" | "import" | "merge"
  >();
  return {
    manage,
    openManage,
    mobile,
    toggle,
    hide,
    filters,
    toggleFilters,
    panel,
  };
}
