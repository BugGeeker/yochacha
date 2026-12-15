import { ref, watch } from "vue";
import { localize } from "./messages";
import type { Params } from "./messages";
import type { Status } from "@yochacha/api-client";
export const languages = {
  "zh-CN": "简体中文",
  "zh-TW": "繁體中文",
  "ja-JP": "日本語",
  "ko-KR": "한국어",
  "en-US": "English",
};
export type Locale = keyof typeof languages;
export function matchLocale(values: readonly string[]): Locale | undefined {
  for (const value of values) {
    const [base, ...rest] = value.trim().toLowerCase().split("-");
    if (base === "zh")
      return rest.some((s) => ["hant", "tw", "hk", "mo"].includes(s))
        ? "zh-TW"
        : "zh-CN";
    if (base === "ja") return "ja-JP";
    if (base === "ko") return "ko-KR";
    if (base === "en") return "en-US";
  }
}
export const locale = ref<Locale>(matchLocale(navigator.languages) ?? "en-US");
let identity: string | undefined;
export function applyStatus(status: Status) {
  const id = status.user?.id;
  if (id === identity && !id && !status.siteLocale) return;
  identity = id;
  locale.value =
    matchLocale([
      status.locale ?? "",
      ...navigator.languages,
      status.siteLocale ?? "",
    ]) ?? "en-US";
}
export async function saveLocale(value: string) {
  const id = identity;
  const { setLanguage } = await import("./features/account/language");
  if (id !== identity) return;
  await setLanguage({ body: { locale: value } });
  if (id === identity) locale.value = value as Locale;
}
watch(
  locale,
  (v) => {
    document.documentElement.lang = v;
    const brand = v.startsWith("zh-") ? "Yochacha 私匣" : "Yochacha";
    document.title = brand + " · " + translate("私人画廊");
    document
      .querySelector('meta[name="description"]')
      ?.setAttribute(
        "content",
        brand +
          " · " +
          translate(
            "自托管的私人图片与视频收藏工具，支持加密存储、连续阅读和备份恢复。",
          ),
      );
  },
  { immediate: true, flush: "sync" },
);
export function translate(value: unknown, params?: Params) {
  return localize(locale.value, value, params);
}
