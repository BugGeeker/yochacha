import {
  type Studio,
  type Creator,
  getCollection,
  setMembership,
  setOrder,
  editCollection,
  setCollectionTags,
  type Collection,
} from "@yochacha/api-client";
import { creditResolver, studioInput } from "../../shared/studio";
import type { Ref } from "vue";
import type { fields } from "./draft";
// 只有在服务端确认后才推进本地版本。失败保留未提交字段和最后一次已确认的详情。
export async function persist(
  detail: Ref<Collection | undefined>,
  draft: ReturnType<typeof fields>,
  tags: string[],
  ids: string[],
  changes: { removed: boolean; order: boolean; info: boolean; tags: boolean },
  studios: Studio[] = [],
  creators: Creator[] = [],
) {
  const d = detail.value!;
  const id = d.id;
  const keep = new Set(ids);
  let revision = d.revision;
  if (changes.removed) {
    const result = await setMembership({ id, body: { revision, items: ids } });
    revision = result.revision;
    detail.value = {
      ...d,
      revision,
      items: d.items.filter((c) => keep.has(c.id)),
      cover: d.cover && keep.has(d.cover) ? d.cover : null,
    };
  }
  const changedCredits =
    JSON.stringify(draft.creators) !==
    JSON.stringify(d.creators.map((c) => c.name));
  const changedStudio = draft.studio.trim() !== (d.studio ?? "");
  if (changes.info || changes.tags) {
    const studio = changedStudio
      ? studioInput(draft.studio, studios)
      : undefined;
    const body = {
      title: draft.title.trim(),
      category: draft.category,
      ...studio,
      creators: changedCredits
        ? creditResolver([...creators, ...d.creators])(draft.creators)
        : undefined,
      issue: Number(draft.issue),
      cover: draft.cover,
      revision,
    };
    await editCollection({ id, body });
    detail.value = {
      ...detail.value!,
      revision: ++revision,
      title: body.title,
      category: body.category || null,
      studio: draft.studio.trim() || null,
      studioId: studio ? studio.studioId : d.studioId,
      issue: body.issue,
      cover: body.cover,
    };
  }
  if (changedCredits && changes.info) {
    const updated = await getCollection({ id });
    if (updated.revision !== revision)
      throw Error("作品集已变更，请刷新后再保存");
    detail.value = updated;
    draft.creators = updated.creators.map((c) => c.name);
  }
  if (changes.tags) {
    await setCollectionTags({ id, body: { tags } });
    detail.value = { ...detail.value!, tags };
    draft.tags = tags.slice();
    draft.pendingTag = "";
  }
  if (changes.order)
    return setOrder({
      id,
      body: {
        revision,
        mode: draft.mode,
        assetIds: draft.mode === "manual" ? ids : [],
      },
    });
  return changedStudio && !changedCredits
    ? getCollection({ id })
    : detail.value!;
}
