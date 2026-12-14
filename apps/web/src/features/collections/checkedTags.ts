import { mergeTags } from "@yochacha/ui";

export function checkedTags(existing: string[], pending: string) {
  const labels = mergeTags(existing, pending);
  if (labels.length > 100) throw Error("最多添加 100 个标签");
  const encoder = new TextEncoder();
  if (labels.some((t) => encoder.encode(t).length > 128 || /\p{Cc}/u.test(t)))
    throw Error("单个标签不能超过 128 个字节或包含控制字符");
  return labels;
}
