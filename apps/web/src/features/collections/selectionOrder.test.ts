import { expect, it } from "vitest";
import { moveGroup, stepGroup } from "./selectionOrder";

const items = Array.from("abcdef", (id) => ({ id }));
const selected = new Set(["d", "b"]);
const ids = (rows: typeof items) => rows.map((r) => r.id).join("");
it("拖动非连续选区时保留原相对次序，拖动未选作品只移动该项", () => {
  expect(ids(moveGroup(items, selected, 1, 4))).toBe("acebdf");
  expect(ids(moveGroup(items, selected, 3, 0))).toBe("bdacef");
  expect(ids(moveGroup(items, selected, 0, 2))).toBe("bcadef");
  expect(moveGroup(items, selected, 1, 1)).toBe(items);
  expect(moveGroup(items, selected, -1, 0)).toBe(items);
  expect(ids(items)).toBe("abcdef");
});
it("逐步移动时选区遇到边界停下，不互换或丢失作品", () => {
  expect(ids(stepGroup(items, selected, 1))).toBe("acbedf");
  expect(ids(stepGroup(items, selected, -1))).toBe("badcef");
  const edges = new Set(["a", "b", "e", "f"]);
  expect(ids(stepGroup(items, edges, 1))).toBe("cabdef");
  expect(ids(stepGroup(items, edges, -1))).toBe("abcefd");
});
