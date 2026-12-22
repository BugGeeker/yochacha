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
  if (!Number.isFinite(speed) || speed <= 0 || size <= 0) return "";
  const total = Math.ceil(size / speed);
  const values = {
    speed: bytes(speed),
    hours: Math.floor(total / 3600),
    minutes: Math.floor(total / 60) % 60,
    seconds: total % 60,
  };
  if (values.hours)
    return translate(
      "{speed}/秒 · 约 {hours} 小时 {minutes} 分 {seconds} 秒",
      values,
    );
  if (values.minutes)
    return translate("{speed}/秒 · 约 {minutes} 分 {seconds} 秒", values);
  return translate("{speed}/秒 · 约 {seconds} 秒", values);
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
