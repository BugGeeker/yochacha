// Build-time only. The browser receives these messages, never the full catalog.
import { column, localize } from "../../messages";

export const delay = 10_000;

function messages(locale: keyof typeof column) {
  const t = (key: string) => localize(locale, key);
  return {
    unsupported: t("当前浏览器不支持此页面，请升级浏览器或改用最新版 Chrome。"),
    slow: t("加载时间较长，请继续等待或刷新页面。"),
    failed: t("页面加载失败，请刷新重试。"),
    reload: t("重新加载"),
  };
}

export const copy = Object.fromEntries(
  (Object.keys(column) as (keyof typeof column)[]).map((locale) => [
    locale,
    messages(locale),
  ]),
);
export type StartupCopy = typeof copy;

const waiting = "页面仍在加载。请稍候或刷新页面，并确认已启用 JavaScript。";
export const fallback = {
  zh: waiting,
  en: localize("en-US", waiting),
  reload: "重新加载" + " / " + localize("en-US", "重新加载"),
  delay: String(delay),
};
