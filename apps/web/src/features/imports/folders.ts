import { directoryKey } from "../../shared/studio";
import type { Entry } from "./sources";

export type Destination = {
  mode: string;
  category?: string;
  splitKey?: string;
  creator: string;
  others?: string[];
  title: string;
  studio: string;
  issue: string;
};

const album = /^(?:\[([^\]]+)\]|【([^】]+)】|［([^］]+)］)\s*(.+)$/u;
const numbered = /^(?:(?:no|vol)\.?\s*\d+|第\s*\d+\s*期|\d{2,}\s+\S)/i;

export function parseFolder(folder: string) {
  const parts = folder.split("/");
  const leaf = parts.at(-1)!;
  const match = album.exec(leaf.trim());
  if (match) {
    const creator = (match[1] ?? match[2] ?? match[3]!).trim();
    const title = match[4]!.trim();
    if (creator && title)
      return { format: "sjhs_format" as const, name: folder, creator, title };
  }
  return {
    format: "normal" as const,
    name: folder,
    creator: parts.at(-2) ?? "",
    title: leaf,
  };
}

// Resolve the collection once for all of its descendants. The existing
// media layout is a hint for a directory with no files of its own, never
// a filter on which of its children can follow.
const mediaFolder =
  /^(图包|圖包|图|圖|图片|圖片|视频|視頻|影片|images?|photos?|videos?)$/i;
function collectionRoots(paths: Iterable<string>) {
  const roots = new Set<string>();
  const containers = new Set<string>();
  const media = new Map<string, Set<string>>();
  for (const path of paths) {
    if (!path) continue;
    roots.add(path);
    const parts = path.split("/");
    // A library or creator can have a loose cover of its own. It must
    // never absorb a clearly identified collection further down the path.
    let boundary = parts.findIndex((part) => numbered.test(part.trim()));
    let bracket = parts.length - 1;
    while (bracket >= 0 && !album.test(parts[bracket]!.trim())) bracket--;
    if (bracket >= 0 && (boundary < 0 || bracket === boundary - 1))
      boundary = bracket;
    if (boundary >= 0) {
      roots.add(parts.slice(0, boundary + 1).join("/"));
      for (let i = 1; i <= boundary; i++)
        containers.add(parts.slice(0, i).join("/"));
      continue;
    }
    for (let i = 1; i < parts.length; i++) {
      const name = parts[i]!.trim();
      if (!mediaFolder.test(name)) continue;
      const parent = parts.slice(0, i).join("/");
      if (!media.has(parent)) media.set(parent, new Set());
      media.get(parent)!.add(name);
    }
  }
  for (const [parent, children] of media)
    if (parent.includes("/") || children.size > 1) roots.add(parent);
  for (const path of containers) roots.delete(path);
  return roots;
}

function rootFor(path: string, roots: Set<string>) {
  for (let i = path.indexOf("/"); i >= 0; i = path.indexOf("/", i + 1)) {
    const ancestor = path.slice(0, i);
    if (roots.has(ancestor)) return ancestor;
  }
  return path;
}

// The API limits titles to 500 UTF-8 bytes. Keep the child name visible
// when adding the parent prefix would exceed the limit.
function separateTitle(parent: string, relative: string) {
  const title = parent + " · " + relative;
  const encoder = new TextEncoder();
  if (encoder.encode(title).length <= 500) return title;
  const leaf = relative.split("/").at(-1)!;
  return leaf.slice(0, encoder.encodeInto(leaf, new Uint8Array(500)).read);
}

export type FolderRow = {
  id: string;
  name: string;
  format: "normal" | "sjhs_format";
  images: number;
  videos: number;
  group: Destination;
  children: { path: string; count: number }[];
  // Keep the original destination even if the last child is split off.
  parent?: { name: string; group: Destination };
};

export function groupFiles(
  entries: Entry[],
  creator = "",
  collection = "",
  previous: FolderRow[] = [],
  locale?: string,
  studio = "",
  recognize = false,
  toggle?: string,
) {
  const order = new Intl.Collator(locale, { numeric: true });
  const sources = new Map<string, { images: number; videos: number }>();
  for (const { folder, kind } of entries) {
    let counts = sources.get(folder);
    if (!counts) {
      counts = { images: 0, videos: 0 };
      sources.set(folder, counts);
    }
    if (kind === "image") counts.images++;
    else counts.videos++;
  }
  const roots = collectionRoots(sources.keys());
  const edits = new Map<string, Destination>();
  const separated = new Map<string, FolderRow>();
  for (const row of previous) {
    const owner = row.parent ?? row;
    edits.set(owner.name, owner.group);
    if (row.parent) separated.set(row.name, row);
  }
  // Keep the parent available when only the detached subtree remains.
  for (const row of separated.values()) {
    if (sources.has(row.name)) roots.add(row.parent!.name);
  }
  const splitPaths = new Set(separated.keys());
  if (toggle && !splitPaths.delete(toggle)) splitPaths.add(toggle);
  const bySource = new Map<string, FolderRow>();
  const rows = new Map<string, FolderRow>();
  for (const [folder, counts] of sources) {
    const root = rootFor(folder, roots);
    // An explicit split applies to the whole subtree. A more specific
    // split wins until the user rejoins it.
    let name = folder;
    while (name !== root && !splitPaths.has(name))
      name = name.slice(0, name.lastIndexOf("/"));
    const split = name !== root;
    let row = rows.get(name);
    if (!row) {
      const parsed = parseFolder(root);
      const group = edits.get(root) ?? {
        mode: collection
          ? "existing:" + collection
          : root || creator || studio
            ? "new"
            : "",
        ...folderDefaults(parsed, creator, studio, recognize),
      };
      edits.set(root, group);
      row = {
        id: (split ? "split" : parsed.format) + ":" + name,
        name,
        format: parsed.format,
        images: 0,
        videos: 0,
        group,
        children: [],
      };
      if (split) {
        row.parent = { name: root, group };
        const draft = separated.get(name)?.group ?? {
          mode: "new",
          creator: group.creator,
          others: group.others?.slice(),
          studio: group.studio,
          issue: "",
          title: separateTitle(
            group.title.trim() || parsed.title,
            name.slice(root.length + 1),
          ),
        };
        // The server merges equal metadata unless given a distinct batch key.
        row.group = { ...draft, splitKey: "split-" + rows.size };
      }
      rows.set(name, row);
    }
    row.images += counts.images;
    row.videos += counts.videos;
    if (folder !== name)
      row.children.push({ path: folder, count: counts.images + counts.videos });
    bySource.set(folder, row);
  }
  for (const row of rows.values())
    row.children.sort((a, b) => order.compare(a.path, b.path));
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
  const title = parsed.title;
  const author = parsed.creator;
  if (!recognize)
    return { creator: creator || author, title, studio, issue: "" };
  const parts = parsed.name.split("/");
  return {
    creator: creator || author,
    title,
    studio: parts.at(parsed.format === "normal" ? -3 : -2)?.trim() || studio,
    issue: folderIssue(title),
  };
}

// Recompute from the original path, leaving individually edited fields alone.
export function toggleRecognition(
  row: Pick<FolderRow, "name" | "group" | "parent">,
  creator: string,
  studio: string,
  enabled: boolean,
) {
  if (row.parent) return;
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
    g.splitKey ?? "",
  ]);
}
