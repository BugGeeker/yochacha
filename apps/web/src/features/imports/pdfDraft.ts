import type { Entry } from "./sources";
import type { FolderRow } from "./folders";
import type { Summary } from "@yochacha/api-client";
const clean = (s: string) => s.normalize("NFKC").trim().replace(/\s+/g, " ");
export function publication(name: string) {
  const title = clean(name.replace(/\.pdf$/i, ""));
  const issue =
    /^(.+?)\s+((?:19|20)\d{2})[年 ._-]+(?:第\s*)?(\d{1,3})\s*(?:月|期|号)?$/u.exec(
      title,
    );
  const volume =
    /^(.+?)\s*(?:第\s*(\d{1,4})\s*[巻卷册冊]|\s+(?:vol(?:ume)?\.?\s*)?(\d{1,3}))(?:(?:\s+[-–—:]\s*|[：:])(.+))?$/iu.exec(
      title,
    );
  const prefix = /^(.{2,}?)\s+[-–—]\s+.+$/u.exec(title);
  const series = issue?.[1] ?? volume?.[1];
  return {
    title,
    series: series?.trim() ?? "",
    edition: Number(issue?.[3] ?? volume?.[2] ?? volume?.[3]) || undefined,
    year: Number(issue?.[2]) || undefined,
    prefix: prefix?.[1] ?? "",
  };
}
export type Volume = ReturnType<typeof publication> & {
  entry: Entry;
  id: string;
  category: string;
  author: string;
  suggestion?: string;
  pages?: number;
  problem?: string;
};
export type Work = {
  id: string;
  mode: string;
  title: string;
  category: string;
  items: Volume[];
  cover: string;
  manual?: boolean;
  merged?: boolean;
  edited?: boolean;
};
let counter = 0;
export function work(items: Volume[], title = "", mode = ""): Work {
  return {
    items,
    title,
    mode,
    category: "",
    id: "work-" + ++counter,
    cover: items[0]!.id,
  };
}
// Vue wraps fnOS file descriptors in proxies. The scan index survives both
// reactive views and re-grouping, even when multiple files have the same name.
export function sourceKey(entry: Entry) {
  return "scanIndex" in entry ? entry.scanIndex : entry.file;
}
export function arrange(
  entries: Entry[],
  folders: FolderRow[],
  albums: Summary[],
  collection = "",
  previous: Work[] = [],
) {
  // A grouped preview row represents multiple original directories.
  const bySource = new Map<string, FolderRow>();
  for (const folder of folders) {
    if (folder.name) bySource.set(folder.name, folder);
    for (const child of folder.children) bySource.set(child.path, folder);
  }
  const saved = new Map(
    previous.flatMap((w) =>
      w.items.map((v) => [sourceKey(v.entry), v] as const),
    ),
  );
  const existing = new Set(entries.map(sourceKey));
  const works = previous.filter(
    (w) => w.edited && w.items.every((v) => existing.has(sourceKey(v.entry))),
  );
  const pinned = new Set(
    works.flatMap((w) => w.items.map((v) => sourceKey(v.entry))),
  );
  const groups = new Map<string, Volume[]>();
  for (const entry of entries) {
    if (entry.kind !== "pdf" || pinned.has(sourceKey(entry))) continue;
    const v: Volume = saved.get(sourceKey(entry)) ?? {
      entry,
      ...publication(entry.file.name),
      id: "pdf-" + ++counter,
      category: "",
      author: "",
    };
    const key =
      v.series && v.edition
        ? JSON.stringify([entry.folder, v.series, !!v.year])
        : v.id;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(v);
  }
  for (const list of groups.values()) {
    const v = list[0]!;
    const numbered =
      !!v.series &&
      !!v.edition &&
      new Set(list.map((item) => [item.year, item.edition].join("/"))).size ===
        list.length;
    const matches = numbered
      ? albums.filter((a) => clean(a.title) === v.series)
      : [];
    const target = collection || (matches.length === 1 ? matches[0]!.id : "");
    if (numbered && (list.length > 1 || target)) {
      list.sort((a, b) =>
        v.year
          ? b.year! - a.year! || b.edition! - a.edition!
          : a.edition! - b.edition!,
      );
      const row = work(list, v.series, target ? "existing:" + target : "new");
      if (v.year) row.category = "periodical";
      works.push(row);
    } else
      for (const item of list) {
        const folder = bySource.get(item.entry.folder);
        const follows =
          folder &&
          [folder.group.title, item.entry.folder.split("/").at(-1)!].some(
            (s) => clean(s) === item.title,
          );
        works.push(
          work(
            [item],
            item.title,
            collection
              ? "existing:" + collection
              : follows
                ? "folder:" + folder.id
                : "",
          ),
        );
      }
  }
  return works;
}
export function suggestions(rows: Work[]) {
  const groups = new Map<string, Work[]>();
  for (const w of rows) {
    const item = w.items[0]!;
    if (w.mode || w.items.length !== 1 || !item.prefix || item.series) continue;
    const key = JSON.stringify([item.entry.folder, item.prefix]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(w);
  }
  return Array.from(groups.values()).filter((list) => list.length > 1);
}
