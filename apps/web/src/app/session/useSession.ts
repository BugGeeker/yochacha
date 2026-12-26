import { applySkinTone, toneVersion } from "../../skinTone";
import {
  prepare,
  useDistribution,
  clearStreams,
} from "../../features/media/distribution";
import { applyStatus } from "../../locale";
import { subscribeEvents } from "@yochacha/api-client";
import { computed, ref, watch, onUnmounted } from "vue";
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
  const status = ref<Status>(),
    renamed = ref(false),
    mask = ref<"automatic" | "manual" | "leaving" | "changed">(),
    checking = ref(false),
    reconnecting = ref(false),
    failure = ref(""),
    pulse = ref(0);
  // A lifecycle check can temporarily conceal a live view without asking the
  // user to resume. Only an automatic mask follows the system preference.
  const masked = computed(() =>
    mask.value === "automatic"
      ? status.value?.autoHideGallery !== false
      : !!mask.value,
  );
  let seq = 0;
  let away = false;
  let statusFailed = false;
  // The status endpoint may recover without a health or event-stream transition.
  const { connected, retry } = useHealth(() => {
    if (statusFailed) void refresh();
  });
  const offline = computed(
    () => connected.value === false || reconnecting.value || !!failure.value,
  );
  const { maintenance, restoring, task } = useMaintenance(
    status,
    failure,
    () => {
      seq++;
      reconnecting.value = false;
      checking.value = away && !!status.value?.user;
      if (!status.value?.user || mask.value === "automatic")
        mask.value = undefined;
    },
  );
  const activity = useRenewal(() =>
    masked.value || checking.value || restoring.value
      ? null
      : status.value?.user,
  );
  function automatic() {
    if (!status.value?.user) return;
    mask.value ??= "automatic";
    checking.value = true;
  }
  const unsubscribe = onExpired(end);
  const refresh = () => checkStatus(false);
  const resume = () => checkStatus(true);
  async function checkStatus(resumeRequested: boolean) {
    if (mask.value === "leaving" || restoring.value || !connected.value) return;
    statusFailed = false;
    const ticket = ++seq;
    const previous = status.value?.user;
    const toneTicket = toneVersion();
    try {
      // Only retry transport failures on the read-only status request.
      // A newer refresh or logout invalidates both retries and late failures.
      let next: Status;
      for (let attempt = 0; ; attempt++) {
        try {
          next = await getStatus(AbortSignal.timeout(15000));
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
      const user = next.user;
      reconnecting.value = false;
      checking.value = away && !!user;
      if (!user) {
        mask.value = undefined;
      } else if (
        previous?.step === "ready" &&
        user.step === "ready" &&
        (previous.id !== user.id || previous.sessionId !== user.sessionId)
      ) {
        // Another tab replaced the cookie. Never resume the old view.
        mask.value = "changed";
        void router.replace("/");
      } else if (!away && connected.value && !restoring.value) {
        if (resumeRequested) {
          mask.value = undefined;
          if (user.step === "ready") activity();
        } else if (
          mask.value === "automatic" &&
          (user.step !== "ready" || next.autoHideGallery === false)
        ) {
          mask.value = undefined;
        }
      }
    } catch (e) {
      if (ticket !== seq) return;
      statusFailed = true;
      failure.value = message(e);
      checking.value = false;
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
  function reconnect() {
    checking.value = false;
    if (connected.value === false) void retry();
    else void refresh();
  }
  watch(connected, (ok) => {
    if (ok) reconnect();
    else {
      seq++;
      reconnecting.value = true;
      checking.value = false;
    }
  });
  function end() {
    void router.replace("/");
    seq++;
    useDistribution("");
    applySkinTone();
    status.value = undefined;
    mask.value = undefined;
    checking.value = false;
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
    seq++;
    mask.value = "leaving";
    try {
      if (lock) await lockAll();
      else await withSessionCookie(() => logout());
      end();
    } catch (e) {
      if (mask.value === "leaving") {
        mask.value = "manual";
        failure.value = message(e);
      }
    }
  }
  function key(e: KeyboardEvent) {
    if (e.key === "Escape" && e.shiftKey && status.value?.user) {
      e.preventDefault();
      e.stopPropagation();
      hide();
    }
  }
  function hide() {
    if (!status.value?.user || mask.value === "leaving") return;
    // A pending click on Continue must not undo a newer manual hide.
    seq++;
    mask.value = "manual";
    reconnecting.value = false;
    checking.value = false;
  }
  function pageHide() {
    away = true;
    automatic();
  }
  function returned() {
    away = false;
    recheck();
  }
  function recheck() {
    checking.value = !!status.value?.user;
    if (connected.value === false) void retry();
    else void refresh();
  }
  function pageShow(event: PageTransitionEvent) {
    if ((event.persisted || away) && !document.hidden) returned();
  }
  function visibility() {
    if (!document.hidden) return returned();
    away = true;
    checking.value = !!status.value?.user;
  }
  window.addEventListener("session-ended", end);
  window.addEventListener("username-changed", renamedAccount);
  window.addEventListener("keydown", key, true);
  window.addEventListener("pagehide", pageHide);
  window.addEventListener("pageshow", pageShow);
  document.addEventListener("visibilitychange", visibility);
  onUnmounted(() => {
    unsubscribe();
    window.removeEventListener("session-ended", end);
    window.removeEventListener("username-changed", renamedAccount);
    window.removeEventListener("keydown", key, true);
    window.removeEventListener("pagehide", pageHide);
    window.removeEventListener("pageshow", pageShow);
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
          favorites: () => window.dispatchEvent(new Event("favorites-changed")),
          disconnected() {
            if (restoring.value) return;
            reconnecting.value = true;
            void refresh();
          },
          reconnected: () => {
            reconnect();
            window.dispatchEvent(new Event("favorites-changed"));
          },
        }),
      );
    },
  );
  return {
    connected,
    retry,
    offline,
    status,
    renamed,
    masked,
    checking,
    leaving: computed(() => mask.value === "leaving"),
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
