import { computed, ref, type ComputedRef, type Ref } from "vue";
import type { Studio } from "@yochacha/api-client";

export function useDirectoryLayout(
  user: string,
  byStudio: ComputedRef<boolean>,
  studios: Ref<Studio[]>,
) {
  const key = (kind: string) => "yochacha.directory." + user + "." + kind;
  function read(kind: string) {
    try {
      const saved = localStorage.getItem(key(kind));
      if (saved === "cards" || saved === "list") return saved === "cards";
    } catch {
      /* Preferences can be ephemeral. */
    }
  }
  const preferences = ref({
    creators: read("creators"),
    studios: read("studios"),
  });
  const kind = computed(() => (byStudio.value ? "studios" : "creators"));
  return computed({
    get: () =>
      preferences.value[kind.value] ??
      (byStudio.value && studios.value.some((s) => s.profile.background)),
    set: (cards: boolean) => {
      preferences.value[kind.value] = cards;
      try {
        localStorage.setItem(key(kind.value), cards ? "cards" : "list");
      } catch {
        /* Keep the choice for this session. */
      }
    },
  });
}
