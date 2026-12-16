import type { Collection } from "@yochacha/api-client";
import { checkedTags } from "./checkedTags";
export function fields(d: Collection) {
  return {
    title: d.title,
    category: d.category ?? "",
    studio: d.studio ?? "",
    creators: d.creators.map((p) => p.name),
    issue: d.issue ? String(d.issue) : "",
    tags: d.tags.slice(),
    pendingTag: "",
    cover: d.cover,
    mode: d.orderMode,
  };
}
export function conflicts(a: Collection, b: Collection) {
  // 标签和创作者名称也能从其他页面单独修改，不一定更新作品集版本。
  return (
    a.revision !== b.revision ||
    a.studio !== b.studio ||
    a.creators.length !== b.creators.length ||
    a.creators.some(
      (p, i) => p.id !== b.creators[i]?.id || p.name !== b.creators[i]?.name,
    ) ||
    a.tags.join("，") !== b.tags.join("，")
  );
}
export function validate(draft: ReturnType<typeof fields>) {
  const ok = (v: string) =>
    v.trim().length > 0 &&
    new TextEncoder().encode(v.trim()).length <= 500 &&
    !/\p{Cc}/u.test(v.trim());
  if (
    !ok(draft.title) ||
    draft.creators.some((name) => name.trim() && !ok(name))
  )
    throw Error("请检查名称或创作者，内容不能为空或过长");
  if (draft.studio.trim() && !ok(draft.studio)) throw Error("名称无效");
  const n = Number(draft.issue);
  if (draft.issue && (!Number.isInteger(n) || n < 1 || n > 4294967295))
    throw Error("期号应为正整数");
  return checkedTags(draft.tags, draft.pendingTag);
}
