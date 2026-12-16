import {
  createCollection,
  editAsset,
  setAssetTags,
} from "@yochacha/api-client";
export async function newCollection(
  title: string,
  creators: import("@yochacha/api-client").CreditInput[],
  issue: number,
  tags: string[],
  category: string,
  studio: { studioId?: string | null; studio?: string },
) {
  await createCollection({
    body: { title, creators, issue, tags, category, ...studio },
  });
}
export async function editItem(
  id: string,
  title: string,
  author: string,
  tags: string[],
  target: import("@yochacha/api-client").Summary | undefined,
  category: string,
  edition: number,
  publicationYear: number,
) {
  await editAsset({
    id,
    body: {
      title,
      author,
      category,
      edition,
      publicationYear,
      collection: target?.id,
      audience: target?.audience ?? undefined,
    },
  });
  await setAssetTags({ id, body: { tags } });
}
