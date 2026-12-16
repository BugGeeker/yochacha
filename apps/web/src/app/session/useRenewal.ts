import { watch } from "vue";
import { renewSession, type Status } from "@yochacha/api-client";
import { withSessionCookie } from "../../shared/sessionCookie";

const interval = 60_000;

// Only actual input is activity. Scroll events can also come from restoring
// a route or the automatic reader, so listen to the initiating input instead.
export function useRenewal(current: () => Status["user"] | undefined) {
  let activity = () => {};
  watch(
    () => {
      const u = current();
      return u?.step === "ready" && u.rememberMe ? u.sessionId : null;
    },
    (id, _, cleanup) => {
      if (!id) return;
      const sessionId = id;
      const controller = new AbortController();
      const { signal } = controller;
      let timer: number | undefined;
      let last = -Infinity;
      let lastInput = -Infinity;

      // Browsers may suspend timers while a tab is hidden or a device sleeps.
      // Never turn a delayed callback into activity on the next visit.
      const stale = () =>
        signal.aborted ||
        document.hidden ||
        Date.now() - lastInput > interval ||
        current()?.sessionId !== sessionId;
      document.addEventListener(
        "visibilitychange",
        () => {
          if (!document.hidden) return;
          clearTimeout(timer);
          timer = undefined;
          lastInput = -Infinity;
        },
        { signal },
      );

      async function send() {
        timer = undefined;
        if (stale()) return;
        last = performance.now();
        try {
          await withSessionCookie(async () => {
            if (stale()) return;
            const updated = await renewSession(
              { body: { sessionId } },
              typeof AbortSignal.any === "function" &&
                typeof AbortSignal.timeout === "function"
                ? AbortSignal.any([signal, AbortSignal.timeout(15000)])
                : signal,
            );
            const user = current();
            if (user?.sessionId === sessionId)
              user.expiresAt = updated.expiresAt;
          });
        } catch {
          // 401 is handled by the API client. Retry transport errors only on
          // further interaction, never from an unattended heartbeat.
        }
      }
      activity = () => {
        if (document.hidden) return;
        lastInput = Date.now();
        if (timer !== undefined) return;
        const delay = last + interval - performance.now();
        if (delay <= 0) void send();
        else timer = window.setTimeout(send, delay);
      };
      const input = (ev: Event) => {
        if (ev.isTrusted) activity();
      };
      for (const type of ["pointerdown", "wheel", "keydown", "touchmove"]) {
        window.addEventListener(type, input, {
          signal,
          passive: true,
          capture: true,
        });
      }
      cleanup(() => {
        controller.abort();
        clearTimeout(timer);
        activity = () => {};
      });
    },
    { immediate: true, flush: "sync" },
  );
  return () => activity();
}
