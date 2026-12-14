import type { Page } from "@yochacha/api-client";
export async function loadThrough(
  request: (cursor: string) => Promise<Page>,
  initial: string,
  count: number,
  target: string | undefined,
  active: () => boolean,
) {
  const data = await request(initial);
  while (
    active() &&
    data.nextCursor &&
    (data.items.length < count ||
      (target && !data.items.some((c) => c.id === target)))
  ) {
    const more = await request(data.nextCursor);
    data.items.push(...more.items);
    data.nextCursor = more.nextCursor;
  }
  return data;
}
