import {
  computed,
  provide,
  ref,
  watch,
  type InjectionKey,
  type Ref,
} from "vue";
import type { Status } from "@yochacha/api-client";

export const imageVisibility: InjectionKey<{
  enabled: Readonly<Ref<boolean>>;
  blurred: Ref<boolean>;
  toggle: () => void;
}> = Symbol("imageVisibility");

export function provideImageVisibility(status: Ref<Status | undefined>) {
  const key = computed(() => {
    const current = status.value;
    return current?.user?.step === "ready" && current.privacyAction === "blur"
      ? "yochacha.imagesHidden." + current.user.id
      : "";
  });
  const blurred = ref(false);
  watch(
    key,
    (name) => {
      try {
        blurred.value = !!name && localStorage.getItem(name) === "1";
      } catch {
        blurred.value = false;
      }
    },
    { immediate: true },
  );
  watch(
    blurred,
    (active, _, cleanup) => {
      if (!active) return;
      const root = document.documentElement.classList;
      root.add("images-hidden");
      cleanup(() => root.remove("images-hidden"));
    },
    { flush: "sync" },
  );
  function toggle() {
    if (!key.value) return;
    blurred.value = !blurred.value;
    try {
      localStorage.setItem(key.value, blurred.value ? "1" : "0");
    } catch {
      // 本地存储不可用时，当前页面仍可切换。
    }
  }
  provide(imageVisibility, {
    enabled: computed(() => !!key.value),
    blurred,
    toggle,
  });
}
