import { getCollectionPage, type CollectionPage } from "@yochacha/api-client";

export type Direction = "next" | "previous";
function extendWindow(
  pages: CollectionPage[],
  page: CollectionPage,
  direction?: Direction,
) {
  if (!direction) return [page];
  return direction === "previous"
    ? [page, ...pages.slice(0, 2)]
    : [...pages.slice(-2), page];
}

export function collectionWindow() {
  let pages: CollectionPage[] = [];
  let pending: AbortController | undefined;
  function cancel() {
    pending?.abort();
    pending = undefined;
  }
  function clear() {
    cancel();
    pages = [];
  }
  async function read(
    id: string,
    grant: string | null,
    direction?: Direction,
    around?: string,
  ) {
    cancel();
    const controller = new AbortController();
    pending = controller;
    const page = await getCollectionPage(
      {
        id,
        query: {
          grant: grant ?? undefined,
          limit: direction ? 192 : 96,
          around: direction ? undefined : around,
          after:
            direction === "next"
              ? (pages.at(-1)?.nextCursor ?? undefined)
              : undefined,
          before:
            direction === "previous"
              ? (pages[0]?.previousCursor ?? undefined)
              : undefined,
        },
      },
      controller.signal,
    );
    controller.signal.throwIfAborted();
    const next = extendWindow(pages, page, direction);
    return {
      album: page.album,
      items: next.flatMap((p) => p.items),
      start: next[0]!.start,
      previous: next[0]!.previousCursor,
      next: next.at(-1)!.nextCursor,
      // Commit only if navigation and the visible anchor still match.
      apply() {
        pages = next;
      },
    };
  }
  return { read, clear };
}
