import type { Entry } from "./sources";

export type Destination = { mode: string; creator: string; title: string };

// Restrict automatic matching to an album itself or its media subtrees.
// A bracket in an unrelated ancestor must not absorb an ordinary library.
const mediaFolder =
  /^(图包|圖包|图|圖|图片|圖片|视频|視頻|影片|images?|photos?|videos?)$/i;
const album = /^(?:\[([^\]]+)\]|【([^】]+)】|［([^］]+)］)\s*(.+)$/u;

export function parseFolder(folder: string) {
  const parts = folder.split("/");

  for (let i = parts.length - 1; i >= 0; i--) {
    const match = album.exec(parts[i]!.trim());
    if (!match) continue;
    if (i < parts.length - 1 && !mediaFolder.test(parts[i + 1]!.trim())) break;
    const creator = (match[1] ?? match[2] ?? match[3]!).trim();
    const title = match[4]!.trim();
    if (!creator || !title) break;
    return {
      format: "sjhs_format" as const,
      name: parts.slice(0, i + 1).join("/"),
      creator,
      title,
    };
  }
  return {
    format: "normal" as const,
    name: folder,
    creator: parts.at(-2) ?? "",
    title: parts.at(-1) ?? "",
  };
}

export type FolderRow = {
  id: string;
  name: string;
  format: "normal" | "sjhs_format";
  images: number;
  videos: number;
  group: Destination;
};

export function groupFiles(
  entries: Entry[],
  creator = "",
  collection = "",
  previous: FolderRow[] = [],
  locale?: string,
) {
  const order = new Intl.Collator(locale, { numeric: true });
  const edits = new Map(previous.map((row) => [row.id, row.group]));
  const bySource = new Map<string, FolderRow>();
  const rows = new Map<string, FolderRow>();
  for (const { folder, kind } of entries) {
    let row = bySource.get(folder);
    if (!row) {
      const parsed = parseFolder(folder);
      const id = parsed.format + ":" + parsed.name;
      row = rows.get(id);
      if (!row) {
        const group = edits.get(id) ?? {
          mode: collection
            ? "existing:" + collection
            : folder || creator
              ? "new"
              : "",
          creator: creator || parsed.creator,
          title: parsed.title,
        };
        row = {
          id,
          name: parsed.name,
          format: parsed.format,
          images: 0,
          videos: 0,
          group,
        };
        rows.set(id, row);
      }
      bySource.set(folder, row);
    }
    if (kind === "image") row.images++;
    else row.videos++;
  }
  return {
    bySource,
    folders: Array.from(rows.values()).sort((a, b) =>
      order.compare(a.name, b.name),
    ),
  };
}
