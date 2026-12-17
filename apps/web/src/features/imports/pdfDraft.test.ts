import { expect, it } from "vitest";
import { arrange, suggestions } from "./pdfDraft";
import { groupFiles } from "./folders";
import type { Entry } from "./sources";
function document(name: string, folder = ""): Entry {
  return {
    kind: "pdf",
    format: "PDF",
    file: new File(["%PDF-"], name + ".pdf"),
    folder,
  };
}
it("groups explicit volumes without guessing a genre or merging prefix matches", () => {
  const docs = [
    "Luna 02 - Return",
    "Luna 01 - Mission",
    "旅人 第4巻",
    "旅人 第1巻",
    "旅人 第2巻",
    "旅人 第3巻",
    "Press - A",
    "Press - B",
    "Press - C",
    "Poems - 秋（一）",
  ].map((n) => document(n));
  const works = arrange(docs, [], []);
  expect(works).toHaveLength(6);
  expect(works.flatMap((w) => w.items)).toHaveLength(10);
  expect(works[0]?.items.map((v) => v.edition)).toEqual([1, 2]);
  expect(works[1]?.items.map((v) => v.edition)).toEqual([1, 2, 3, 4]);
  expect(works.every((w) => !w.category)).toBe(true);
  expect(suggestions(works).map((g) => g.length)).toEqual([3]);
});
it("keeps duplicate numbers and unrelated files apart", () => {
  const photo: Entry = {
    kind: "image",
    format: "PNG",
    file: new File([""], "sea.png"),
    folder: "海岸",
  };
  const folders = groupFiles([photo]).folders;
  const docs = ["海岸", "清单", "Story 1", "Story 01"].map((name) =>
    document(name, "海岸"),
  );
  const works = arrange(docs, folders, []);
  expect(works.map((w) => w.mode)).toEqual([
    "folder:" + folders[0]?.id,
    "",
    "",
    "",
  ]);
});
it("orders the same issue in different years newest first", () => {
  const works = arrange(
    ["Report 2025-05", "Report 2026-05", "Report 2026-01"].map((n) =>
      document(n),
    ),
    [],
    [],
  );
  expect(works[0]?.items.map((v) => [v.year, v.edition])).toEqual([
    [2026, 5],
    [2026, 1],
    [2025, 5],
  ]);
});

it("子目录合并、拆出及并回时，同名 PDF 始终指向对应的媒体行", () => {
  const root = "甲/NO.014",
    folder = root + "/特报-集合";
  const image = (folder: string): Entry => ({
    folder,
    kind: "image",
    format: "PNG",
    file: new File([""], "photo.png"),
  });
  const entries = [image(root), image(folder)];
  const pdf = document("特报-集合", folder);
  let plan = groupFiles(entries);
  for (const count of [1, 2, 1]) {
    expect(plan.folders).toHaveLength(count);
    const works = arrange([...entries, pdf], plan.folders, []);
    expect(works[0]!.mode).toBe("folder:" + plan.bySource.get(folder)!.id);
    plan = groupFiles(
      entries,
      "",
      "",
      plan.folders,
      undefined,
      "",
      false,
      folder,
    );
  }
});
