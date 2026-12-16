import { directoryKey } from "../../shared/studio";
import type { Entry } from "./sources";

export type Destination = {
  mode: string;
  category?: string;
  creator: string;
  others?: string[];
  title: string;
  studio: string;
  issue: string;
};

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
  studio = "",
  recognize = false,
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
            : folder || creator || studio
              ? "new"
              : "",
          ...folderDefaults(parsed, creator, studio, recognize),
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

// Only run these heuristics after the user chooses studio recognition.
function folderDefaults(
  parsed: ReturnType<typeof parseFolder>,
  creator: string,
  studio: string,
  recognize: boolean,
) {
  let title = parsed.title;
  let author = parsed.creator;
  if (!recognize)
    return { creator: creator || author, title, studio, issue: "" };
  const parts = parsed.name.split("/");
  if (
    parsed.format === "normal" &&
    parts.length >= 4 &&
    mediaFolder.test(title.trim())
  ) {
    parts.pop();
    title = parts.at(-1)!;
    author = parts.at(-2)!;
  }
  return {
    creator: creator || author,
    title,
    studio: parts.at(parsed.format === "normal" ? -3 : -2)?.trim() || studio,
    issue: folderIssue(title),
  };
}

// Recompute from the original path, leaving individually edited fields alone.
export function toggleRecognition(
  row: FolderRow,
  creator: string,
  studio: string,
  enabled: boolean,
) {
  const parsed = parseFolder(row.name);
  const previous = folderDefaults(parsed, creator, studio, !enabled);
  const next = folderDefaults(parsed, creator, studio, enabled);
  for (const key of ["studio", "creator", "title", "issue"] as const) {
    if (key === "creator" && row.group.others?.length) continue;
    if (row.group[key] === previous[key]) row.group[key] = next[key];
  }
}

export function folderIssue(title: string) {
  const numbers = new Set<number>();
  for (const m of title.matchAll(
    /第\s*([0-9]+)\s*期|\bvol\.?\s*([0-9]+)(?![0-9]|\.[0-9])/gi,
  )) {
    numbers.add(Number(m[1] ?? m[2]));
  }
  const n = [...numbers][0];
  return numbers.size === 1 && n && n <= 4294967295 ? String(n) : "";
}

// Same identity as the commit transaction. Titles remain case sensitive.
export function groupCredits(g: Destination) {
  return [g.creator, ...(g.others ?? [])].map((n) => n.trim()).filter(Boolean);
}
export function groupKey(g: Destination) {
  return JSON.stringify([
    directoryKey(g.studio),
    groupCredits(g).map(directoryKey),
    g.title.trim(),
    Number(g.issue),
    g.category ?? "",
  ]);
}
