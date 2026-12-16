import { errorKey } from "../messages";
import { translate } from "../locale";
import type { Summary } from "@yochacha/api-client";
export const message = (e: unknown) =>
  e instanceof Error && !(e instanceof TypeError)
    ? errorKey(e.message)
    : "连接中断，请检查服务后重试";
export const bytes = (n: number) =>
  n >= 1073741824
    ? (n / 1073741824).toFixed(2) + " GB"
    : n >= 1048576
      ? (n / 1048576).toFixed(1) + " MB"
      : Math.ceil(n / 1024) + " KB";
export function issueLabel(issue: number | string) {
  return translate("第 {issue} 期", { issue });
}
export function remaining(speed: number, size: number) {
  return translate("{speed}/秒 · 约 {seconds} 秒", {
    speed: bytes(speed),
    seconds: Math.ceil(size / speed),
  });
}
export const collectionLabel = (c: Summary) =>
  [
    c.studio,
    c.creatorNames?.join("、") ?? c.author,
    c.issue ? issueLabel(c.issue) : "",
    c.title,
  ]
    .filter(Boolean)
    .join(" · ");
