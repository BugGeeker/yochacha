import {
  createCollection,
  editAsset,
  getCollection,
  setAssetTags,
  setMembership,
} from "@yochacha/api-client";
export async function newCollection(
  title: string,
  creators: import("@yochacha/api-client").CreditInput[],
  issue: number,
  tags: string[],
  studio: { studioId?: string | null; studio?: string },
) {
  await createCollection({ body: { title, creators, issue, tags, ...studio } });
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
