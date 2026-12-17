import type { App } from "vue";

// Only the initial render belongs to the startup guard. Restore Vue's normal
// error handling for all later updates, including session and network errors.
function mount(app: App) {
  const root = document.getElementById("app");
  if (!root) throw new Error("Missing application root");
  const previous = app.config.throwUnhandledErrorInProduction;
  app.config.throwUnhandledErrorInProduction = true;
  try {
    app.mount(root);
    if (!root.firstElementChild) throw new Error("Empty initial render");
  } finally {
    app.config.throwUnhandledErrorInProduction = previous;
  }
}

export async function start(prepare: () => Promise<App>) {
  const notice = document.getElementById("startup");
  if (notice?.dataset.state === "unsupported") return;
  try {
    mount(await prepare());
  } catch (error) {
    notice?.dispatchEvent(new Event("startup:failed"));
    console.error(error);
    return;
  }
  // Even if the guard request failed, remove the static fallback on success.
  notice?.dispatchEvent(new Event("startup:ready"));
  notice?.remove();
}
