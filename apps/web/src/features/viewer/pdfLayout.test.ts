import { afterEach, expect, it, vi } from "vitest";
import { usePdfLayout } from "./pdfLayout";

afterEach(() => {
  vi.unstubAllGlobals();
});

function storage() {
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
  });
  return data;
}

it("新文档沿用本机最近选择，文件设置优先，账号隔离", () => {
  const data = storage();
  const a = usePdfLayout("a", "first");
  expect(data.size).toBe(0);
  a.mode.value = "double";
  a.cover.value = false;
  const b = usePdfLayout("a", "second");
  expect(b.mode.value).toBe("double");
  expect(b.cover.value).toBe(true);
  b.zoom.value = 1.5;
  usePdfLayout("a", "third").mode.value = "scroll";
  const first = usePdfLayout("a", "first");
  expect(first.mode.value).toBe("double");
  expect(first.cover.value).toBe(false);
  const second = usePdfLayout("a", "second");
  expect(second.zoom.value).toBe(1.5);
  expect(second.mode.value).toBe("scroll");
  expect(usePdfLayout("b", "first").mode.value).toBe("single");
  first.mode.value = "single";
  expect(usePdfLayout("a", "fourth").mode.value).toBe("single");
});

it("多个标签页分别修改缩放和布局时，保留各自的选择", () => {
  storage();
  const first = usePdfLayout("a", "book");
  const second = usePdfLayout("a", "book");
  first.mode.value = "double";
  first.cover.value = false;
  second.zoom.value = 1.5;
  usePdfLayout("a", "other").mode.value = "scroll";
  const reopened = usePdfLayout("a", "book");
  expect(reopened.mode.value).toBe("double");
  expect(reopened.cover.value).toBe(false);
  expect(reopened.zoom.value).toBe(1.5);
});

it("兼容旧文件设置，忽略损坏的偏好，存储禁用时仍可切换", () => {
  const data = storage();
  data.set("pdf-mode/a/book", '{"mode":"double","cover":false}');
  expect(usePdfLayout("a", "book").mode.value).toBe("double");
  data.set("pdf-mode/a", "invalid");
  data.set("pdf-mode/a/book", '{"mode":"auto","zoom":99}');
  const fallback = usePdfLayout("a", "book");
  expect(fallback.mode.value).toBe("single");
  expect(fallback.zoom.value).toBe(1);
  vi.stubGlobal("localStorage", undefined);
  const reader = usePdfLayout("a", "book");
  reader.mode.value = "scroll";
  expect(reader.mode.value).toBe("scroll");
});
