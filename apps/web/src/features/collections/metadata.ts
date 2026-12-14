import {
  createCollection,
  editCollection,
  editAsset,
  getCollection,
  setCollectionTags,
  setAssetTags,
  setMembership,
  type Created,
} from "@yochacha/api-client";
export function newCollection() {
  let created: Created | undefined;
  let revision = 0;
  return async (
    title: string,
    creator: string,
    issue: number,
    tags: string[],
  ) => {
    const data = { title, creator, issue };
    if (!created) created = await createCollection({ body: { ...data, tags } });
    else {
      await editCollection({ id: created.id, body: { ...data, revision } });
      revision++;
    }
    // 兼容创建和标签分步写入的旧服务。
    if (!created.tagsSaved && tags.length)
      await setCollectionTags({ id: created.id, body: { tags } });
  };
}
export async function editItem(
  id: string,
  title: string,
  author: string,
  tags: string[],
  target: string,
) {
  await editAsset({ id, body: { title, author } });
  await setAssetTags({ id, body: { tags } });
  if (!target) return;
  const detail = await getCollection({ id: target });
  if (!detail.items.some((item) => item.id === id))
    await setMembership({
      id: target,
      body: {
        revision: detail.revision,
        items: [...detail.items.map((item) => item.id), id],
      },
    });
}
