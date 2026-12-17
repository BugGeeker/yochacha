// Standalone classic script. The HTML plugin supplies just these translations.
declare const startupCopy: import("./content").StartupCopy;
declare const startupDelay: number;

(function (root: HTMLElement | null) {
  if (!root) return;
  const message = root.querySelector<HTMLElement>("[data-message]")!;
  const translation = root.querySelector<HTMLElement>("[data-translation]")!;
  const reload = root.querySelector("a")!;

  function language() {
    const values = navigator.languages || [navigator.language || ""];
    for (let i = 0; i < values.length; i++) {
      const tag = values[i]!.trim().toLowerCase().split("-");
      if (tag[0] === "zh")
        return tag.some((s) => /^(hant|tw|hk|mo)$/.test(s)) ? "zh-TW" : "zh-CN";
      if (tag[0] === "en") return "en-US";
      if (tag[0] === "ja") return "ja-JP";
      if (tag[0] === "ko") return "ko-KR";
    }
    return "en-US";
  }
  const lang = language();
  const copy = startupCopy[lang]!;
  const show = (state: "unsupported" | "failed" | "slow") => {
    message.lang = reload.lang = lang;
    message.textContent = copy[state];
    translation.textContent = "";
    reload.textContent = copy.reload;
    reload.style.display = state === "unsupported" ? "none" : "";
    root.setAttribute("data-state", state);
  };
  // Vue, translation, API requests and the initial health check depend on these.
  if (
    typeof Promise !== "function" ||
    typeof Proxy !== "function" ||
    typeof Object.hasOwn !== "function" ||
    typeof window["fetch"] !== "function" ||
    typeof URLSearchParams !== "function" ||
    typeof AbortSignal === "undefined" ||
    typeof AbortSignal.timeout !== "function"
  ) {
    show("unsupported");
    return;
  }

  // Count time spent downloading this script toward the same startup deadline.
  const timer = window.setTimeout(
    () => show("slow"),
    Math.max(0, startupDelay - performance.now()),
  );
  // Vite replaces the marked development entry with a hashed module in production.
  const path = document.currentScript?.getAttribute("data-entry");
  const entry = document.querySelector<HTMLScriptElement>(
    path
      ? 'script[type="module"][src="' + path + '"]'
      : "script[data-app-entry]",
  );
  function retry(event: Event) {
    event.preventDefault();
    location.reload();
  }
  function ready() {
    reload.removeEventListener("click", retry);
    dispose();
  }
  const dispose = () => {
    window.clearTimeout(timer);
    entry?.removeEventListener("error", fail);
    window.removeEventListener("error", onError);
    root.removeEventListener("startup:failed", fail);
    root.removeEventListener("startup:ready", ready);
  };
  function fail() {
    dispose();
    show("failed");
  }
  function onError(event: ErrorEvent) {
    // Module parse/evaluation errors have a filename but no script target.
    if (event.filename && event.filename === entry?.src) fail();
  }
  reload.addEventListener("click", retry);
  entry?.addEventListener("error", fail);
  window.addEventListener("error", onError);
  root.addEventListener("startup:failed", fail);
  root.addEventListener("startup:ready", ready);
})(document.getElementById("startup"));
