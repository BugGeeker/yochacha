import { runInNewContext } from "node:vm";
import { afterEach, expect, it, vi } from "vitest";
import { startupScript } from "./vite.startup";

// Exercise the actual classic script, including its generated language subset.
const source = startupScript();
function launch(compatible = true) {
  vi.useFakeTimers();
  const state = vi.fn();
  const message = { textContent: "" };
  const reload = Object.assign(new EventTarget(), { style: {} });
  const notice = Object.assign(new EventTarget(), {
    querySelector: (selector: string) =>
      selector === "a" ? reload : selector === "[data-message]" ? message : {},
    setAttribute: state,
  });
  const window = Object.assign(new EventTarget(), {
    fetch,
    setTimeout,
    clearTimeout,
  });
  runInNewContext(source, {
    window,
    document: { getElementById: () => notice, querySelector: () => null },
    navigator: { languages: ["fr", "zh-HK"] },
    performance: { now: () => 250 },
    URLSearchParams,
    AbortSignal: compatible ? AbortSignal : undefined,
  });
  return { state, message, notice };
}

afterEach(() => vi.useRealTimers());

it("counts the guard download time and lets failure supersede a slow load", () => {
  const { state, notice, message } = launch();
  vi.advanceTimersByTime(9749);
  expect(state).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(state).toHaveBeenCalledWith("data-state", "slow");
  expect(message.textContent).toContain("載入時間較長");
  notice.dispatchEvent(new Event("startup:failed"));
  expect(state).toHaveBeenLastCalledWith("data-state", "failed");
});

it("never overwrites incompatibility with failure or timeout", () => {
  const { state, notice } = launch(false);
  notice.dispatchEvent(new Event("startup:failed"));
  vi.advanceTimersByTime(20000);
  expect(state).toHaveBeenCalledExactlyOnceWith("data-state", "unsupported");
});

it("releases the timer and ignores late events after a successful mount", () => {
  const { state, notice } = launch();
  notice.dispatchEvent(new Event("startup:ready"));
  expect(vi.getTimerCount()).toBe(0);
  notice.dispatchEvent(new Event("startup:failed"));
  vi.advanceTimersByTime(20000);
  expect(state).not.toHaveBeenCalled();
});
