import { afterEach, expect, it, vi } from "vitest";
import { effectScope, nextTick, reactive, ref } from "vue";
import type { Card } from "@yochacha/api-client";
import { useRetainedImages } from "./useRetainedImages";

vi.mock("./useReadingQuality", () => ({
  listImageId: (c: Card) => c.thumbnail,
  useReadingQuality: () => ({ quality: ref("optimized") }),
}));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("保留已加载的最近图片，限制解码面积，版本失效或移除时释放", async () => {
  vi.useFakeTimers();
  class ImageStub {
    naturalWidth = 2048;
    naturalHeight = 2048;
  }
  vi.stubGlobal("HTMLImageElement", ImageStub);
  vi.stubGlobal("navigator", { deviceMemory: 4 });
  const cards = ref(
    ["a", "b", "c", "d"].map((id) => ({ id, thumbnail: id }) as Card),
  );
  const near = reactive(new Set<string>());
  const scope = effectScope();
  const { idle, remember } = scope.run(() =>
    useRetainedImages(
      () => cards.value,
      () => near,
      true,
    ),
  )!;
  const visit = async (card: Card, loaded = true) => {
    near.add(card.id);
    await nextTick();
    if (loaded) remember(card, { target: new ImageStub() } as unknown as Event);
    near.clear();
    await nextTick();
  };
  const [a, b, c, d] = cards.value;
  await visit(a!);
  await visit(b!);
  await visit(a!);
  await visit(c!);
  await visit(d!, false);
  expect([...idle]).toEqual(["a", "c", "d"]);
  vi.advanceTimersByTime(1200);
  expect([...idle]).toEqual(["a", "c"]);
  await visit(d!, false);
  remember(d!, { target: new ImageStub() } as unknown as Event);
  vi.advanceTimersByTime(1500);
  expect([...idle]).toEqual(["c", "d"]);
  cards.value = [{ ...d!, thumbnail: "updated" }];
  await nextTick();
  expect(idle.size).toBe(0);
  scope.stop();
});
