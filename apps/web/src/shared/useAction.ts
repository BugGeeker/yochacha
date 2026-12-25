import { ref } from "vue";
import { message } from "./format";
export function useAction() {
  const busy = ref(false),
    submitting = ref(false),
    error = ref("");
  async function run(fn: () => Promise<void>, write = false) {
    if (busy.value) return;
    busy.value = true;
    submitting.value = write;
    error.value = "";
    try {
      await fn();
    } catch (e) {
      error.value = message(e);
    } finally {
      busy.value = false;
      submitting.value = false;
    }
  }
  const submit = (fn: () => Promise<void>) => run(fn, true);
  return { busy, error, run, submit, submitting };
}
