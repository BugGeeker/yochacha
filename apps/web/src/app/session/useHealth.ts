import { health } from "@yochacha/api-client";
import { ref, onMounted, onUnmounted } from "vue";
export function healthy(value: unknown) {
  return (
    typeof value === "object" &&
    value !== null &&
    "status" in value &&
    value.status === "ok"
  );
}
export function useHealth() {
  const connected = ref<boolean | null>(null);
  let timer: number;
  async function retry() {
    try {
      connected.value = healthy(await health(AbortSignal.timeout(4000)));
    } catch {
      connected.value = false;
    }
  }
  onMounted(() => {
    void retry();
    timer = window.setInterval(retry, 15000);
  });
  onUnmounted(() => clearInterval(timer));
  return { connected, retry };
}
