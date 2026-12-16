import { effectScope, nextTick, shallowRef } from "vue";
import { expect, it, vi } from "vitest";
import { type Card } from "@yochacha/api-client";
import {
  fastThumbnails,
  useThumbnailLoading,
  thumbnailGroup,
} from "./thumbnailLoading";

it("省流、低带宽或高延迟时允许中止离屏缩略图", () => {
  expect(fastThumbnails({})).toBe(true);
  expect(fastThumbnails({ downlink: 1.65, rtt: 100 })).toBe(true);
  expect(fastThumbnails({ saveData: true })).toBe(false);
  expect(fastThumbnails({ effectiveType: "3g" })).toBe(false);
  expect(fastThumbnails({ rtt: 200 })).toBe(false);
  expect(fastThumbnails({ downlink: 0.8 })).toBe(false);
});

it("慢响应后按缩略图版本保留加载方式，列表刷新不重载，移出窗口后释放", async () => {
  const scope = effectScope();
  const disconnect = vi.fn();
  let sample: (ms: number[]) => void;
  vi.stubGlobal("navigator", {});
  vi.stubGlobal(
    "PerformanceObserver",
    class {
      constructor(callback: (list: unknown) => void) {
        sample = (ms) =>
          callback({
            getEntries: () =>
              ms.map((duration) => ({
                initiatorType: "img",
                name: "/api/assets/a/variants/b",
                duration,
              })),
          });
      }
      observe() {}
      disconnect = disconnect;
    },
  );
  try {
    const card = { thumbnail: "a" } as Card;
    const items = shallowRef([card]);
    const direct = scope.run(() => useThumbnailLoading(() => items.value))!;
    expect(direct(card)).toBe(true);
    sample!([150, 180, 15, 160]);
    expect(direct({ thumbnail: "b" } as Card)).toBe(true);
    sample!([160, 160]);
    items.value = [{ ...card }];
    await nextTick();
    expect(direct(items.value[0]!)).toBe(true);
    expect(direct({ ...card, thumbnail: "c" })).toBe(false);
    items.value = [];
    await nextTick();
    expect(direct(card)).toBe(false);
    expect(disconnect).toHaveBeenCalled();
  } finally {
    scope.stop();
    vi.unstubAllGlobals();
  }
});

it("只合并同组、非共享且不同的缩略图，保留原顺序", () => {
  const items = ["a", "b", "c", "d", "e", "f"].map(
    (thumbnail) => ({ thumbnail }) as Card,
  );
  const pooled = () => false;
  expect(thumbnailGroup(items, 2, pooled)).toEqual({
    versions: "a,b,c,d",
    index: 2,
  });
  expect(thumbnailGroup(items, 5, pooled)).toEqual({
    versions: "e,f",
    index: 1,
  });
  expect(thumbnailGroup(items.slice(0, 5), 4, pooled)).toBeUndefined();
  expect(thumbnailGroup([items[0]!, items[0]!], 0, pooled)).toBeUndefined();
  expect(thumbnailGroup(items, 0, (c) => c.thumbnail === "b")).toBeUndefined();
  items[1]!.grant = "shared";
  expect(thumbnailGroup(items, 0, pooled)).toBeUndefined();
});
