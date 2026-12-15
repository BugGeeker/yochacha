import { errorKey } from "../../messages";
import { ref, onUnmounted, type Ref } from "vue";
import { useRouter } from "vue-router";
import {
  restoreStatus,
  getStatus,
  type Status,
  type Task,
} from "@yochacha/api-client";
export function useMaintenance(
  status: Ref<Status | undefined>,
  failure: Ref<string>,
  masked: Ref<boolean>,
) {
  const router = useRouter();
  const restoring = ref(false),
    task = ref<Task>();
  let proof: { id: string; token: string } | undefined;
  let interval = 0;
  function maintenance(event?: Event) {
    if (event instanceof CustomEvent) proof = event.detail;
    if (restoring.value) return;
    restoring.value = true;
    const check = async () => {
      try {
        const state = await getStatus();
        if (state.resetFailed) status.value = state;
        if (!state.maintenance) {
          clearInterval(interval);
          interval = 0;
          restoring.value = false;
          const initiator = proof;
          if (initiator && (state.setup || state.user)) {
            const detail = await restoreStatus({
              id: initiator.id,
              setupToken: initiator.token,
            }).catch(() => undefined);
            if (detail)
              failure.value = detail.error
                ? errorKey(detail.error)
                : "恢复未完成，已回到原库";
          }
          proof = undefined;
          task.value = undefined;
          masked.value = false;
          status.value = state;
          if (!state.user) void router.replace("/");
          else if (state.user.admin && initiator)
            void router.replace({ query: { panel: "settings" } });
          return;
        }
        if (proof) {
          task.value = await restoreStatus({
            id: proof.id,
            setupToken: proof.token,
          });
        } else task.value = state.restore ?? undefined;
      } catch {
        /* 服务重启后继续检查 */
      }
    };
    interval = window.setInterval(() => void check(), 1000);
  }
  window.addEventListener("restore-start", maintenance);

  onUnmounted(() => {
    window.removeEventListener("restore-start", maintenance);
    clearInterval(interval);
    proof = undefined;
  });
  return { maintenance, restoring, task };
}
