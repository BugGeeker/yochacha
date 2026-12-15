import { expect, it, vi } from "vitest";
import catalog from "./messages.json";
import { localize, column, errorKey } from "./messages";

it("renders every catalog entry in all five languages, including singular counts", () => {
  for (const [lang, index] of Object.entries(column)) {
    const locale = lang as keyof typeof column;
    for (const [key, row] of Object.entries(catalog)) {
      const expected = index < 0 ? key : row[index];
      expect(localize(locale, key), key).toBe(expected);
      const vars = Object.fromEntries(
        Array.from(key.matchAll(/\{(\w+)\}/g), (m) => [m[1]!, 1]),
      );
      const rendered = localize(locale, key, vars);
      expect(rendered, key).not.toMatch(/\{\w+\}/);
      if (Object.keys(vars).length) expect(rendered, key).toContain("1");
    }
  }
});
it("keeps unknown notices and errors distinct in the active language", () => {
  for (const [lang, index] of Object.entries(column)) {
    const locale = lang as keyof typeof column;
    expect(localize(locale, "暂未收录的提示")).toBe(
      index < 0 ? "提示" : catalog.提示[index],
    );
    expect(localize(locale, errorKey("some diagnostic"))).toBe(
      index < 0 ? "请求未完成" : catalog.请求未完成[index],
    );
  }
});
it("does not translate or interpolate user content twice", () => {
  const name = "保存 $& {name} $1";
  expect(localize("en-US", "新建「{name}」", { name })).toBe(
    "Create “" + name + "”",
  );
  expect(localize("en-US", "导入 {count} 项", { count: 1 })).toBe(
    "Import 1 item",
  );
  expect(localize("en-US", "导入 {count} 项", { count: 2 })).toBe(
    "Import 2 items",
  );
  expect(localize("ja-JP", errorKey("Incorrect password"))).toBe(
    "パスワードが違います",
  );
  expect(localize("ko-KR", "AVIF")).toBe("AVIF");
});
it("translates dynamic worker diagnostics and keeps status codes", async () => {
  vi.stubGlobal("document", {
    documentElement: {},
    createElement: () => ({}),
    querySelector: () => null,
  });
  vi.stubGlobal("navigator", { languages: ["en-US"] });
  try {
    const { probeMessage } = await import("./features/account/probeMessage");
    expect(
      probeMessage({
        status: "pass",
        message: "通过",
        label: "无签名",
        http: 403,
      }),
    ).toBe("Passed · Unsigned HTTP 403");
    expect(
      probeMessage({
        status: "fail",
        message: "失败，请检查反向代理",
        label: "登录路由隔离",
        http: 200,
      }),
    ).toContain("Login route isolation HTTP 200");
    expect(
      probeMessage({
        status: "fail",
        message: "无法确认",
        label: "签名错误",
        hint: "请检查错误响应的 CORS 设置",
      }),
    ).toBe(
      "Unverified · Invalid signature · Check the CORS settings on error responses.",
    );
  } finally {
    vi.unstubAllGlobals();
  }
});
