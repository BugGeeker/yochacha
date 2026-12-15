import { effectScope } from "vue";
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

it("连续慢响应只改变新卡片的加载方式，不重复请求已挂载图片", () => {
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
    const direct = scope.run(useThumbnailLoading)!;
    const card = {} as Card;
    expect(direct(card)).toBe(true);
    sample!([150, 180, 15, 160]);
    expect(direct({} as Card)).toBe(true);
    sample!([160, 160]);
    expect(direct(card)).toBe(true);
    expect(direct({} as Card)).toBe(false);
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
  expect(thumbnailGroup(items, 2)).toEqual({ versions: "a,b,c,d", index: 2 });
  expect(thumbnailGroup(items, 5)).toEqual({ versions: "e,f", index: 1 });
  expect(thumbnailGroup(items.slice(0, 5), 4)).toBeUndefined();
  expect(thumbnailGroup([items[0]!, items[0]!], 0)).toBeUndefined();
  items[1]!.grant = "shared";
  expect(thumbnailGroup(items, 0)).toBeUndefined();
});
