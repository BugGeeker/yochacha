import messages from "./messages.json";

export type Params = Record<string, string | number>;
export const column = {
  "zh-CN": -1,
  "zh-TW": 0,
  "en-US": 1,
  "ja-JP": 2,
  "ko-KR": 3,
};
const catalog: Record<string, string[]> = messages;
const formats = new Set(["CDN", "AVIF", "WebP", "AV1", "H.264"]);

// English is the only supported language with a distinct singular form.
const singular = new Map([
  [
    "保存后将从本集移出 {count} 项作品。作品仍在「全部媒体」中，其他作品集不受影响。",
    "Saving will remove {count} work from this collection. It’ll remain in All media and other collections.",
  ],
  ["{count} 部作品", "{count} work"],
  ["{count} 项", "{count} item"],
  ["{count} 项作品", "{count} work"],
  ["{count} 个作品集", "{count} collection"],
  ["共 {count} 个作品集", "{count} collection total"],
  ["{count} 位创作者", "{count} creator"],
  ["{count} 个厂牌", "{count} studio"],
  ["导入 {count} 项", "Import {count} item"],
  ["移动 {count} 项", "Move {count} item"],
  ["已选 {count} 项", "{count} item selected"],
  ["待移出 {count} 项", "{count} item pending removal"],
  ["已跳过 {count} 个不支持的文件。", "Skipped {count} unsupported file."],
  [
    "已共享给 {count} 人。接收者也可下载自动保留的原文件。",
    "Shared with {count} person. They can also download any originals kept automatically.",
  ],
  ["· 将同步给 {count} 人", "· Will be shared with {count} person"],
  ["· 已共享给 {count} 人", "· Shared with {count} person"],
  [
    "授权有效期为 {count} 小时，锁库将暂停处理。",
    "Authorization lasts {count} hour. Locking the library pauses processing.",
  ],
  [
    "临时文件默认保留 {count} 天",
    "Temporary files are kept for {count} day by default",
  ],
]);

// Only system messages go through this function. Substitute user text last,
// so filenames, tags and names can never be interpreted as translation keys.
export function localize(
  locale: keyof typeof column,
  value: unknown,
  params?: Params,
) {
  if (typeof value !== "string") return String(value ?? "");
  const key = value.trim().replace(/\s+/g, " ");
  if (!key || formats.has(key)) return value;
  const index = column[locale];
  const lookup = (id: string) =>
    Object.hasOwn(catalog, id)
      ? index < 0
        ? id
        : catalog[id]?.[index]?.trim()
      : undefined;
  const text =
    (locale === "en-US" && params?.count === 1 && singular.get(key)) ||
    lookup(key) ||
    lookup("提示")!;
  const result = text.replace(/\{(\w+)\}/g, (token, name: string) =>
    params && Object.hasOwn(params, name) ? String(params[name]) : token,
  );
  return value.replace(value.trim(), () => result);
}

// API errors may already be localized. Keep a key while a dialog is open
// so changing the language also updates the existing error.
export function errorKey(text: string) {
  if (Object.hasOwn(catalog, text)) return text;
  return (
    Object.keys(catalog).find((key) => catalog[key]!.includes(text)) ??
    "请求未完成"
  );
}
