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
export function useHealth(onStillHealthy: () => void) {
  const connected = ref<boolean | null>(null);
  let timer: number;
  let sequence = 0;
  async function retry() {
    const ticket = ++sequence;
    try {
      const ok = healthy(await health(AbortSignal.timeout(4000)));
      if (ticket !== sequence) return;
      if (ok && connected.value) onStillHealthy();
      connected.value = ok;
    } catch {
      if (ticket === sequence) connected.value = false;
    }
  }
  onMounted(() => {
    void retry();
    timer = window.setInterval(retry, 15000);
  });
  onUnmounted(() => clearInterval(timer));
  return { connected, retry };
}
