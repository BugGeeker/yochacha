import { ref, watch } from "vue";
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
    const [base, ...rest] = value.toLowerCase().split("-");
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
    const titles = {
      "zh-CN": "私人画廊",
      "zh-TW": "私人相簿",
      "en-US": "Private gallery",
      "ja-JP": "プライベートギャラリー",
      "ko-KR": "개인 갤러리",
    };
    document.title = "Yochacha 私匣 · " + titles[v];
    const descriptions = {
      "zh-CN":
        "自托管的私人图片与视频收藏工具，支持加密存储、连续阅读与备份恢复。",
      "zh-TW": "自架私人相片與影片收藏庫，支援加密儲存、連續瀏覽及備份還原。",
      "en-US":
        "A self-hosted private gallery for photos and videos, with encrypted storage, continuous reading and backups.",
      "ja-JP":
        "写真と動画を自分のサーバーで管理。暗号化保存、連続閲覧、バックアップに対応。",
      "ko-KR":
        "사진과 동영상을 위한 개인 갤러리. 암호화 저장, 연속 보기 및 백업을 지원합니다.",
    };
    document
      .querySelector('meta[name="description"]')
      ?.setAttribute("content", "Yochacha 私匣 · " + descriptions[v]);
  },
  { immediate: true },
);
import messages from "./messages.json";
const column = { "zh-CN": -1, "zh-TW": 0, "en-US": 1, "ja-JP": 2, "ko-KR": 3 };
export function translate(value: unknown): string {
  if (typeof value !== "string") return String(value ?? "");
  const index = column[locale.value];
  if (index < 0) return value;
  const key = value.trim().replace(/\s+/g, " ");
  if (!Object.hasOwn(messages, key)) return value;
  return value.replace(
    value.trim(),
    messages[key as keyof typeof messages][index] ?? value,
  );
}
