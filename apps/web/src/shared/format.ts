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
export const collectionLabel = (c: Summary) =>
  [c.author, c.issue ? "第 " + c.issue + " 期" : "", c.title]
    .filter(Boolean)
    .join(" · ");
