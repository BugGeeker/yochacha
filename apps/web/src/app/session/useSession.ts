import { applySkinTone, toneVersion } from "../../skinTone";
import {
  prepare,
  useDistribution,
  clearStreams,
} from "../../features/media/distribution";
import { applyStatus } from "../../locale";
import { subscribeEvents } from "@yochacha/api-client";
import { ref, watch, onUnmounted } from "vue";
import { useRouter } from "vue-router";
import {
  onExpired,
  getStatus,
  lock as lockAll,
  logout,
  type Status,
} from "@yochacha/api-client";
import { message } from "../../shared/format";
import { withSessionCookie } from "../../shared/sessionCookie";
import { useRenewal } from "./useRenewal";
import { useHealth } from "./useHealth";
import { useMaintenance } from "../maintenance/useMaintenance";
export function useSession() {
  const router = useRouter();
  const { connected, retry } = useHealth();
  const status = ref<Status>(),
    renamed = ref(false),
    masked = ref(false),
    failure = ref(""),
    pulse = ref(0);
  let seq = 0;
  const { maintenance, restoring, task } = useMaintenance(
    status,
    failure,
    masked,
  );
  const activity = useRenewal(() =>
    masked.value || restoring.value ? null : status.value?.user,
  );
  async function resume() {
    const original = status.value?.user?.sessionId;
    await refresh();
    if (failure.value || restoring.value || !status.value?.user) return;
    masked.value = false;
    if (original === status.value.user.sessionId) activity();
  }
  const unsubscribe = onExpired(end);
  async function refresh() {
    const ticket = ++seq;
    const toneTicket = toneVersion();
    try {
      // Only retry transport failures on the read-only status request.
      // A newer refresh or logout invalidates both retries and late failures.
      let next: Status;
      for (let attempt = 0; ; attempt++) {
        try {
          next = await getStatus();
          break;
        } catch (error) {
          if (!(error instanceof TypeError) || attempt >= 2) throw error;
          await new Promise((resolve) =>
            window.setTimeout(resolve, 250 * (attempt + 1)),
          );
          if (ticket !== seq) return;
        }
      }
      if (ticket !== seq) return;
      const prefix = await prepare(next);
      if (ticket !== seq) return;
      useDistribution(prefix);
      if (next.maintenance) maintenance();
      if (next.user || next.setup) renamed.value = false;
      applyStatus(next);
      applySkinTone(next, toneTicket);
      status.value = next;
      failure.value = "";
      if (!next.user) masked.value = false;
    } catch (e) {
      if (ticket !== seq) return;
      failure.value = message(e);
      masked.value = true;
    }
  }
  // Refresh the release tag and storage eligibility on settings navigation. A failed optional
  // lookup must not mask the settings page or supersede a session refresh.
  watch(
    () => router.currentRoute.value.name,
    async (name, _, cleanup) => {
      const current = status.value;
      if (name !== "settings" || !current?.user?.admin || masked.value) return;
      const controller = new AbortController();
      cleanup(() => controller.abort());
      const latest = await getStatus(controller.signal).catch(() => undefined);
      if (
        latest?.user?.id === current.user.id &&
        latest.version === current.version &&
        status.value === current
      ) {
        current.updateTag = latest.updateTag;
        current.fixed = latest.fixed;
        current.hasProfileImages = latest.hasProfileImages;
      }
    },
  );
  watch(connected, (ok) => {
    if (ok) void refresh();
    else if (status.value?.user) masked.value = true;
  });
  function end() {
    void router.replace("/");
    seq++;
    useDistribution("");
    applySkinTone();
    status.value = undefined;
    masked.value = false;
    void refresh();
  }
  function renamedAccount() {
    renamed.value = true;
    if (status.value?.user) end();
  }
  const confirmLogout = ref(false);
  watch([masked, restoring, () => status.value?.user?.id], () => {
    if (masked.value || restoring.value) clearStreams();
    confirmLogout.value = false;
  });
  function requestLeave(lock: boolean) {
    if (lock) void leave(true);
    else confirmLogout.value = true;
  }
  async function leave(lock: boolean) {
    confirmLogout.value = false;
    masked.value = true;
    try {
      if (lock) await lockAll();
      else await withSessionCookie(() => logout());
      end();
    } catch (e) {
      failure.value = message(e);
    }
  }
  function key(e: KeyboardEvent) {
    if (e.key === "Escape" && e.shiftKey && status.value?.user) {
      e.preventDefault();
      e.stopPropagation();
      masked.value = true;
    }
  }
  function visibility() {
    if (!document.hidden) void refresh();
  }
  function hide() {
    if (status.value?.user) masked.value = true;
  }
  window.addEventListener("session-ended", end);
  window.addEventListener("username-changed", renamedAccount);
  window.addEventListener("keydown", key, true);
  window.addEventListener("pagehide", hide);
  document.addEventListener("visibilitychange", visibility);
  onUnmounted(() => {
    unsubscribe();
    window.removeEventListener("session-ended", end);
    window.removeEventListener("username-changed", renamedAccount);
    window.removeEventListener("keydown", key, true);
    window.removeEventListener("pagehide", hide);
    document.removeEventListener("visibilitychange", visibility);
  });
  watch(
    () =>
      !restoring.value && status.value?.user?.step === "ready"
        ? status.value.user.sessionId
        : null,
    (id, _, cleanup) => {
      if (!id) return;
      cleanup(
        subscribeEvents({
          maintenance,
          locked: end,
          jobs: () => pulse.value++,
          disconnected() {
            if (restoring.value) return;
            hide();
            void refresh();
          },
        }),
      );
    },
  );
  return {
    connected,
    retry,
    status,
    renamed,
    masked,
    failure,
    pulse,
    restoring,
    task,
    refresh,
    end,
    hide,
    confirmLogout,
    resume,
    requestLeave,
    leave,
  };
}
