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

const namedIssue = /^([\p{L}\p{N}·_]{1,40}?)\s*第\s*\d+\s*期/u;
const batchName =
  /^(?:图包资源|圖包資源|资源合集|資源合集|图包合集|圖包合集|资源包|資源包)(?:[ _.\-]*\d{4}(?:[-.年]?\d{1,2}月?)?)?$/u;

// Strip only a trailing run of media metadata. Require a count so "5G"
// alone remains a title. Never consume a resolution or leave an empty name.
const metadata =
  /(?<![\d.])(?:\d{1,7}\s*[pv]|\d{1,7}(?:\.\d{1,3})?\s*[kmgt](?:i?b)?)$/i;
const separator = /[\s_+·,，、\-–—]+$/u;
const brackets = new Map([
  ["）", "（"],
  [")", "("],
  ["]", "["],
  ["】", "【"],
  ["］", "［"],
]);
function cleanTitle(title: string) {
  let rest = title.trimEnd();
  let count = false;
  while (rest) {
    const open = brackets.get(rest.at(-1)!);
    const start = open ? rest.lastIndexOf(open) : -1;
    if (open && start < 0) break;
    let part = open ? rest.slice(start + 1, -1).trim() : rest;
    let matched = false;
    let hasCount = false;
    while (part) {
      const token = metadata.exec(part);
      if (
        !token ||
        /^(?:360|480|576|720|1080|1440|2160|4320)\s*p$/i.test(token[0])
      )
        break;
      if (/[pv]$/i.test(token[0])) hasCount = true;
      else if (hasCount || count) break; // Keep e.g. "4K" before the counts.
      matched = true;
      part = part.slice(0, token.index).replace(separator, "");
    }
    if (!matched || (open && part)) break;
    count ||= hasCount;
    rest = open ? rest.slice(0, start).replace(separator, "") : part;
  }
  return count && rest ? rest : title;
}

export function parseFolder(folder: string, batch = false) {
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
    creator:
      batch || parts.length === 1
        ? (namedIssue.exec(leaf.trim())?.[1] ?? "")
        : (parts.at(-2) ?? ""),
    title: leaf,
  };
}

export function batchTitle(entries: Pick<Entry, "folder">[], locale?: string) {
  const names = new Set<string>();
  for (const entry of entries) {
    const name = entry.folder.split("/")[0]?.trim();
    if (name) names.add(name);
  }
  if (!names.size) return undefined;
  return [...names]
    .sort(new Intl.Collator(locale, { numeric: true }).compare)
    .join("、");
}

// Resolve the collection once for all of its descendants. The existing
// media layout is a hint for a directory with no files of its own, never
// a filter on which of its children can follow.
const mediaFolder =
  /^(图包|圖包|图|圖|图片|圖片|视频|視頻|影片|images?|photos?|videos?)$/i;
// Different named issues next to one another identify a batch even when
// its own name looks numbered. Count distinct names, not media paths.
function batchParents(paths: string[]) {
  const batches = new Set<string>();
  const authors = new Map<string, string>();
  for (const path of paths) {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) {
      const author = namedIssue.exec(parts[i]!.trim())?.[1];
      const known = batchName.test(parts[i - 1]!.trim());
      if (!known && !author) continue;
      const parent = parts.slice(0, i).join("/");
      if (known || (authors.has(parent) && authors.get(parent) !== author))
        batches.add(parent);
      if (author) authors.set(parent, author);
    }
  }
  return batches;
}

function collectionRoots(paths: string[]) {
  const batches = batchParents(paths);
  const roots = new Set<string>();
  const containers = new Set(batches);
  const media = new Map<string, Set<string>>();
  for (const path of paths) {
    if (!path) continue;
    roots.add(path);
    const parts = path.split("/");
    // A library or creator can have a loose cover of its own. It must
    // never absorb a clearly identified collection further down the path.
    let from = 0;
    if (batches.size) {
      let depth = 1;
      for (let i = path.indexOf("/"); i >= 0; i = path.indexOf("/", i + 1)) {
        if (batches.has(path.slice(0, i))) from = depth;
        depth++;
      }
    }
    let boundary = parts.findIndex(
      (part, i) =>
        i >= from &&
        (numbered.test(part.trim()) || namedIssue.test(part.trim())),
    );
    let bracket = parts.length - 1;
    while (bracket >= from && !album.test(parts[bracket]!.trim())) bracket--;
    if (bracket >= from && (boundary < 0 || bracket === boundary - 1))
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
  return { roots, containers, batches };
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
  batch?: boolean;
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
  cleanTitles = true,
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
  const { roots, containers, batches } = collectionRoots([...sources.keys()]);
  const titleKeys = new Map<string, string>();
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
      const batch =
        root.includes("/") && batches.has(root.slice(0, root.lastIndexOf("/")));
      const parsed = parseFolder(root, batch);
      const title = cleanTitles ? cleanTitle(parsed.title) : parsed.title;
      const group: Destination = edits.get(root) ?? {
        mode: collection
          ? "existing:" + collection
          : !containers.has(root) && (root || creator || studio)
            ? "new"
            : "",
        ...studioDefaults(parsed, studio, recognize),
        creator: creator || parsed.creator,
        title,
      };
      // Distinct source titles must not collide just because counts were removed.
      if (title !== parsed.title) {
        if (!titleKeys.has(parsed.title))
          titleKeys.set(parsed.title, "title-" + titleKeys.size);
        group.splitKey = titleKeys.get(parsed.title);
      }
      edits.set(root, group);
      row = {
        id: (split ? "split" : parsed.format) + ":" + name,
        name,
        format: parsed.format,
        batch,
        images: 0,
        videos: 0,
        group,
        children: [],
      };
      if (split) {
        row.parent = { name: root, group };
        const relative = name.slice(root.length + 1);
        const draft = separated.get(name)?.group ?? {
          mode: "new",
          creator: group.creator,
          others: group.others?.slice(),
          studio: group.studio,
          issue: "",
          title: separateTitle(
            group.title.trim() || parsed.title,
            cleanTitles
              ? relative.split("/").map(cleanTitle).join("/")
              : relative,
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
function studioDefaults(
  parsed: ReturnType<typeof parseFolder>,
  studio: string,
  recognize: boolean,
) {
  if (!recognize) return { studio, issue: "" };
  const label = parsed.name
    .split("/")
    .at(parsed.format === "normal" ? -3 : -2)
    ?.trim();
  return {
    studio: label && !batchName.test(label) ? label : studio,
    issue: folderIssue(parsed.title),
  };
}

// Recompute from the original path, leaving individually edited fields alone.
export function toggleRecognition(
  row: Pick<FolderRow, "name" | "group" | "parent">,
  studio: string,
  enabled: boolean,
) {
  if (row.parent) return;
  const parsed = parseFolder(row.name);
  const previous = studioDefaults(parsed, studio, !enabled);
  const next = studioDefaults(parsed, studio, enabled);
  for (const key of ["studio", "issue"] as const) {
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
