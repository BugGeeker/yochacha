import { ref } from "vue";
import { message } from "./format";
export function useAction() {
  const busy = ref(false),
    error = ref("");
  async function run(fn: () => Promise<void>) {
    if (busy.value) return;
    busy.value = true;
    error.value = "";
    try {
      await fn();
    } catch (e) {
      error.value = message(e);
    } finally {
      busy.value = false;
    }
  }
  return { busy, error, run };
}
