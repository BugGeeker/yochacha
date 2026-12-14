import { locale } from "../locale";
import type { Summary } from "@yochacha/api-client";
export const message = (e: unknown) =>
  e instanceof Error && !(e instanceof TypeError)
    ? e.message
    : "连接中断，请检查服务后重试";
export const bytes = (n: number) =>
  n >= 1073741824
    ? (n / 1073741824).toFixed(2) + " GB"
    : n >= 1048576
      ? (n / 1048576).toFixed(1) + " MB"
      : Math.ceil(n / 1024) + " KB";
export function issueLabel(issue: number | string) {
  switch (locale.value) {
    case "en-US":
      return "No. " + issue;
    case "ja-JP":
      return "第" + issue + "号";
    case "ko-KR":
      return "제" + issue + "호";
    default:
      return "第 " + issue + " 期";
  }
}
export const collectionLabel = (c: Summary) =>
  [c.author, c.issue ? issueLabel(c.issue) : "", c.title]
    .filter(Boolean)
    .join(" · ");
