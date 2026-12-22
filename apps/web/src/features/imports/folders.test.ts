import { expect, it } from "vitest";
import {
  batchTitle,
  groupFiles,
  parseFolder,
  groupKey,
  folderIssue,
  toggleRecognition,
} from "./folders";
import type { Entry } from "./sources";

function file(folder: string, kind: Entry["kind"] = "image"): Entry {
  return {
    folder,
    kind,
    file: new File(["test"], "001"),
    format: kind === "image" ? "JPEG" : "MP4",
  };
}
const root = "资料/[林岚]海岸";
const files = [
  file(root),
  file(root + "/图包"),
  file(root + "/图"),
  file(root + "/视频", "video"),
];
it("合并作品集根目录、图片和视频，保留所有源路径的映射", () => {
  const { folders, bySource } = groupFiles(files);
  expect(folders).toMatchObject([
    {
      name: root,
      format: "sjhs_format",
      images: 3,
      videos: 1,
      group: { mode: "new", creator: "林岚", title: "海岸" },
    },
  ]);
  for (const f of files) expect(bySource.get(f.folder)).toBe(folders[0]);
});

it("不把普通作品集、空括号或更上层的标注当成作者", () => {
  for (const folder of [
    "图库/甲/图包",
    "图库/甲/视频",
    "图库/甲/[]海岸",
    "图库/甲/[林岚]",
    "[资料]图库/甲/01 海岸",
  ]) {
    expect(parseFolder(folder)).toMatchObject({
      format: "normal",
      creator: "甲",
      title: folder.split("/").at(-1),
    });
  }
  expect(parseFolder("图库/甲/01 海岸")).toMatchObject({
    creator: "甲",
    title: "01 海岸",
    format: "normal",
  });
  expect(parseFolder("海岸")).toMatchObject({
    creator: "",
    title: "海岸",
  });
  expect(parseFolder(root + "/精选").format).toBe("normal");
});

it("混合目录、重复的作者、同名的作品集、单视频和独立文件互不覆盖", () => {
  const rows = groupFiles([
    ...files,
    file("图书/乙/海岸"),
    file("【林岚】 夜色/视频", "video"),
    file("［丙］海岸/图包/01"),
    file(""),
  ]);
  expect(rows.folders).toHaveLength(5);
  expect(rows.bySource.get("【林岚】 夜色/视频")).toMatchObject({
    images: 0,
    videos: 1,
    group: { creator: "林岚", title: "夜色" },
  });
  expect(rows.bySource.get("［丙］海岸/图包/01")?.group.creator).toBe("丙");
  expect(rows.bySource.get("")?.group.mode).toBe("");
});

it("追加时保留手动修改，移除后重新添加使用初始值", () => {
  const { folders } = groupFiles(files);
  folders[0]!.group.title = "改名";
  const added = file("图库/乙/花园");
  const next = groupFiles([...files, added], "", "", folders);
  expect(next.bySource.get(root)?.group.title).toBe("改名");
  const remaining = groupFiles([added], "", "", next.folders);
  expect(
    groupFiles(files, "", "", remaining.folders).bySource.get(root)?.group
      .title,
  ).toBe("海岸");
});
it("保留指定的创作者和已有作品集", () => {
  expect(groupFiles(files, "指定作者").folders[0]!.group.creator).toBe(
    "指定作者",
  );
  expect(groupFiles(files, "", "abc").folders[0]!.group.mode).toBe(
    "existing:abc",
  );
});

it("厂牌目录识别须显式启用，同名跨厂牌、同厂牌不同期号分开", () => {
  const files = [
    file("秀人/梨霜儿/Vol.012 海岸"),
    file("另一厂牌/梨霜儿/Vol.012 海岸"),
    file("秀人/[梨霜儿]第 12 期/图包"),
    file("秀人/[梨霜儿]第 12 期/视频", "video"),
    file("梨霜儿/2026-10-01"),
  ];
  const [a, b] = files.map(({ folder }) => folder);
  const original = groupFiles(files);
  const first = original.bySource.get(a!)!.group;
  expect(first).toMatchObject({ studio: "", issue: "" });
  expect(groupKey(first)).toBe(groupKey(original.bySource.get(b!)!.group));
  const parsed = groupFiles(files, "", "", [], undefined, "", true);
  const group = parsed.bySource.get(a!)!.group;
  expect(group).toMatchObject({
    studio: "秀人",
    creator: "梨霜儿",
    issue: "12",
    title: "Vol.012 海岸",
  });
  expect(groupKey(group)).not.toBe(groupKey(parsed.bySource.get(b!)!.group));
  expect(groupKey(group)).not.toBe(groupKey({ ...group, issue: "13" }));
  expect(parsed.bySource.get(files[2]!.folder)).toMatchObject({
    group: { studio: "秀人", issue: "12" },
    images: 1,
    videos: 1,
  });
  expect(parsed.bySource.get(files[4]!.folder)!.group).toMatchObject({
    studio: "",
    issue: "",
  });
  for (const title of [
    "01 海岸",
    "第 1 期 Vol.002",
    "Vol.0",
    "Vol.4294967296",
    "Vol.12.5",
  ])
    expect(folderIssue(title)).toBe("");
});

it("识别普通目录下的图包和视频，保留预选厂牌与手工修改", () => {
  const album = "秀人/梨霜儿/Vol.012 海岸";
  const sources = [
    file(album + "/图包"),
    file(album + "/视频", "video"),
    file("梨霜儿/第 13 期"),
  ];
  const initial = groupFiles(sources, "", "", [], undefined, "预选");
  for (const row of initial.folders) toggleRecognition(row, "预选", true);
  const recognized = groupFiles(sources, "", "", [], undefined, "预选", true);
  expect(initial.folders).toEqual(recognized.folders);
  const image = initial.bySource.get(sources[0]!.folder)!;
  const video = initial.bySource.get(sources[1]!.folder)!;
  expect(image.group).toMatchObject({
    studio: "秀人",
    creator: "梨霜儿",
    issue: "12",
    title: "Vol.012 海岸",
  });
  expect(groupKey(image.group)).toBe(groupKey(video.group));
  expect(initial.bySource.get(sources[2]!.folder)!.group).toMatchObject({
    studio: "预选",
    issue: "13",
  });
  image.group.title = "手动改名";
  image.group.studio = "其他";
  toggleRecognition(image, "预选", false);
  expect(image.group).toMatchObject({
    title: "手动改名",
    studio: "其他",
    issue: "",
  });
});

it("按完整路径合并任意名称的子目录，与文件顺序无关", () => {
  const first = "甲/海岸";
  const extra = first + "/特报-集合";
  const files = [
    file(extra, "video"),
    file(first + "/原片/第 1 天"),
    file(first),
    file(first + "/花絮"),
    file(extra),
    file("甲/海岸二"),
    file("甲/海岸二/特报-集合"),
    file("乙/海岸"),
    file("乙/海岸/花絮"),
  ];
  for (const entries of [files, files.slice().reverse()]) {
    const { folders, bySource } = groupFiles(entries);
    expect(folders).toHaveLength(3);
    expect(bySource.get(extra)).toBe(bySource.get(first));
    expect(bySource.get(first)).toMatchObject({
      images: 4,
      videos: 1,
      group: { creator: "甲", title: "海岸" },
    });
    expect(bySource.get(first)!.children).toContainEqual({
      path: extra,
      count: 2,
    });
    expect(bySource.get("甲/海岸二/特报-集合")!.group.title).toBe("海岸二");
    expect(bySource.get("乙/海岸/花絮")!.group.creator).toBe("乙");
  }
});

it("父目录只含子目录时保留各期边界，并支持任意子目录名", () => {
  for (const parent of [
    "甲/NO.014 海岸",
    "甲/Vol.014 海岸",
    "甲/第 14 期 海岸",
    "[甲]海岸",
    "甲/海岸",
  ]) {
    const entries = [
      file(parent + "/图片"),
      file(parent + "/特报-集合", "video"),
      file(parent + "/视频", "video"),
      file("甲/NO.015/自定义"),
    ];
    const { bySource, folders } = groupFiles(entries);
    expect(folders).toHaveLength(2);
    expect(bySource.get(entries[1]!.folder)).toMatchObject({
      name: parent,
      images: 1,
      videos: 2,
      group: { creator: "甲" },
    });
    expect(bySource.get("甲/NO.015/自定义")!.group.title).toBe("NO.015");
  }
  const library = groupFiles([
    file("作者/图片"),
    file("作者/NO.014"),
    file("作者/NO.015"),
  ]);
  expect(library.folders).toHaveLength(3);
});

it("只拆出所选路径，重算保留手动编辑，并回时使用最新父目标", () => {
  const parent = "厂牌/甲/Vol.012 海岸";
  const child = parent + "/特报-集合";
  const entries = [file(parent), file(child, "video"), file(parent + "/花絮")];
  const first = groupFiles(entries);
  Object.assign(first.folders[0]!.group, { title: "改名", others: ["乙"] });
  const split = groupFiles(
    entries,
    "",
    "",
    first.folders,
    undefined,
    "",
    false,
    child,
  );
  expect(split.folders).toHaveLength(2);
  expect(split.bySource.get(child)!.group).toMatchObject({
    mode: "new",
    title: "改名 · 特报-集合",
    creator: "甲",
    others: ["乙"],
    issue: "",
  });
  expect(split.bySource.get(parent)!.images).toBe(2);
  split.bySource.get(child)!.group.title = "单独标题";
  for (const row of split.folders) toggleRecognition(row, "", true);
  const next = groupFiles(
    [...entries, file(child)],
    "",
    "",
    split.folders,
    undefined,
    "",
    true,
  );
  expect(next.bySource.get(child)).toMatchObject({
    images: 1,
    videos: 1,
    group: { title: "单独标题", issue: "" },
  });
  expect(next.bySource.get(parent)!.group).toMatchObject({
    title: "改名",
    studio: "厂牌",
    issue: "12",
  });
  next.bySource.get(parent)!.group.mode = "existing:123";
  const restored = groupFiles(
    entries,
    "",
    "",
    next.folders,
    undefined,
    "",
    true,
    child,
  );
  expect(restored.folders).toHaveLength(1);
  expect(restored.bySource.get(child)!.group.mode).toBe("existing:123");
});
it("拆出最后一个子目录时不会创建空作品集，可恢复父目标", () => {
  const child = "甲/NO.014/特报-集合",
    entries = [file(child, "video")];
  const grouped = groupFiles(entries, "", "abc");
  const split = groupFiles(
    entries,
    "",
    "abc",
    grouped.folders,
    undefined,
    "",
    false,
    child,
  );
  expect(split.folders).toHaveLength(1);
  expect(split.folders[0]!.group.mode).toBe("new");
  expect(
    groupFiles(
      entries,
      "",
      "abc",
      split.folders,
      undefined,
      "",
      false,
      child,
    ).bySource.get(child)!.group.mode,
  ).toBe("existing:abc");
});

it("单独选择作品根目录时可合并媒体子目录，作者封面不吞并不同期", () => {
  const album = groupFiles([
    file("海岸/图片"),
    file("海岸/视频", "video"),
    file("海岸/自定义"),
  ]);
  expect(album.folders).toMatchObject([{ name: "海岸", images: 2, videos: 1 }]);
  const library = groupFiles([
    file("作者"),
    file("作者/NO.014/特报-集合"),
    file("作者/NO.015/花絮"),
  ]);
  expect(library.folders.map((row) => row.name)).toEqual([
    "作者",
    "作者/NO.014",
    "作者/NO.015",
  ]);
});

it("上层图库或作者目录散放的封面不会吞并明确的作品集", () => {
  const files = [
    file("图库"),
    file("图库/作者"),
    file("图库/作者/NO.014/特报-集合"),
    file("图库/另一位/Vol.15/图片"),
    file("图库/[甲]海岸/幕后/第一天"),
  ];
  const { bySource, folders } = groupFiles(files);
  expect(folders).toHaveLength(5);
  expect(bySource.get(files[2]!.folder)!.group).toMatchObject({
    creator: "作者",
    title: "NO.014",
  });
  expect(bySource.get(files[3]!.folder)!.group).toMatchObject({
    creator: "另一位",
    title: "Vol.15",
  });
  expect(bySource.get(files[4]!.folder)!.group).toMatchObject({
    creator: "甲",
    title: "海岸",
  });
});

it("拆出子目录时保留其后代，单独拆出的后代可独立并回", () => {
  const root = "甲/NO.014",
    child = root + "/特报-集合",
    nested = child + "/拍摄/上午";
  const entries = [file(nested), file(root), file(child, "video")];
  const toggle = (previous: ReturnType<typeof groupFiles>, path: string) =>
    groupFiles(entries, "", "", previous.folders, undefined, "", false, path);
  const split = toggle(groupFiles(entries), child);
  expect(split.bySource.get(nested)).toBe(split.bySource.get(child));
  const deep = toggle(split, nested);
  expect(deep.folders).toHaveLength(3);
  const back = toggle(deep, nested);
  expect(back.bySource.get(nested)).toBe(back.bySource.get(child));
  expect(toggle(back, child).folders).toHaveLength(1);
});

it("同名和超长子目录拆出后不会与父级或彼此重新合并", () => {
  const root = "甲/NO.014",
    a = root + "/a",
    b = root + "/特" + "长".repeat(165);
  const entries = [file(root), file(a), file(b)];
  let plan = groupFiles(entries);
  for (const path of [a, b])
    plan = groupFiles(
      entries,
      "",
      "",
      plan.folders,
      undefined,
      "",
      false,
      path,
    );
  expect(
    new TextEncoder().encode(plan.bySource.get(b)!.group.title).length,
  ).toBeLessThanOrEqual(500);
  for (const row of plan.folders) row.group.title = "同名";
  expect(new Set(plan.folders.map((row) => groupKey(row.group))).size).toBe(3);
});

it("资源目录下分别按姓名和期号建集，外层散图不建集，任意子目录仍跟随", () => {
  for (const batch of ["图包资源202611", "冬季整理", "202611 资源"]) {
    const first = batch + "/王小米第13期 70P1V 2G";
    const second = batch + "/陈圆圆第1期";
    const entries = [
      file(batch),
      file(first),
      file(first + "/花絮", "video"),
      file(second + "/特报-集合"),
    ];
    for (const files of [entries, entries.slice().reverse()]) {
      const { bySource, folders } = groupFiles(files);
      expect(folders.filter((f) => f.group.mode === "new")).toHaveLength(2);
      expect(bySource.get(batch)?.group.mode).toBe("");
      expect(bySource.get(first)).toMatchObject({
        images: 1,
        videos: 1,
        group: { creator: "王小米", title: "王小米第13期", issue: "" },
      });
      expect(bySource.get(first + "/花絮")).toBe(bySource.get(first));
      const row = bySource.get(second + "/特报-集合")!;
      expect(row.name).toBe(second);
      expect(row.group).toMatchObject({
        creator: "陈圆圆",
        title: "陈圆圆第1期",
      });
      toggleRecognition(row, "", true);
      expect(row.group).toMatchObject({
        creator: "陈圆圆",
        issue: "1",
        studio: "",
      });
    }
  }
});

it("精简作品集名仅去掉末尾数量和配套容量，保留原目录、编号及分辨率", () => {
  for (const suffix of [
    " 70P1V 2G",
    " 70 P",
    " 2 v",
    "【70P+1V】[2.5GB]",
    "-70p_1v",
    "（70 P，1 V，2 GB）",
    "70P1V",
  ]) {
    const folder = "[甲]海岸第13期" + suffix;
    const row = groupFiles([file(folder)]).folders[0]!;
    expect(row.name).toBe(folder);
    expect(row.group.title).toBe("海岸第13期");
  }
  for (const title of [
    "NO.014",
    "海岸 1080P",
    "海岸 4K",
    "5G",
    "70P1V 2G",
    "海岸 70P 春日",
    "海岸 202611",
  ]) {
    expect(groupFiles([file(title)]).folders[0]!.group.title).toBe(title);
  }
});

it("精简后同名的不同目录保持独立，重算保留编辑和原始路径", () => {
  const a = "甲/海岸 70P1V 2G",
    b = "甲/海岸 35P",
    c = "甲/海岸";
  const files = [file(a), file(b), file(c), file(a + "/花絮 1V", "video")];
  const plan = groupFiles(files);
  expect(plan.folders.map((row) => row.group.title)).toEqual([
    "海岸",
    "海岸",
    "海岸",
  ]);
  expect(new Set(plan.folders.map((row) => groupKey(row.group))).size).toBe(3);
  const edited = plan.bySource.get(a)!;
  edited.group.title = "自定 10P";
  toggleRecognition(edited, "", true);
  const split = groupFiles(
    files,
    "",
    "",
    plan.folders,
    undefined,
    "",
    true,
    a + "/花絮 1V",
  );
  expect(split.bySource.get(a)?.group.title).toBe("自定 10P");
  expect(split.bySource.get(a + "/花絮 1V")?.group.title).toBe(
    "自定 10P · 花絮",
  );
  const original = groupFiles(
    files,
    "",
    "",
    [],
    undefined,
    "",
    false,
    a + "/花絮 1V",
    false,
  );
  expect(original.bySource.get(a)?.group.title).toBe("海岸 70P1V 2G");
  expect(original.bySource.get(a + "/花絮 1V")?.group.title).toBe(
    "海岸 70P1V 2G · 花絮 1V",
  );
});

it("外层没有散图仍保留两集，指定创作者或已有作品集优先", () => {
  const files = [
    file("图包资源202611/王小米第13期"),
    file("图包资源202611/陈圆圆第1期"),
  ];
  expect(
    groupFiles(files)
      .folders.map((row) => row.group.creator)
      .sort(),
  ).toEqual(["王小米", "陈圆圆"]);
  expect(
    groupFiles(files, "甲", "abc").folders.every(
      (row) => row.group.creator === "甲" && row.group.mode === "existing:abc",
    ),
  ).toBe(true);
  expect(
    groupFiles([file("甲/海岸第13期 70P")]).folders[0]!.group,
  ).toMatchObject({ creator: "甲", title: "海岸第13期" });
  expect(
    groupFiles([file("甲/海岸 4K 70P1V 2GB")]).folders[0]!.group.title,
  ).toBe("海岸 4K");
});

it("批次名称取所选文件夹的顶层目录名", () => {
  expect(batchTitle([file(""), file("")])).toBeUndefined();
  expect(batchTitle([file("海岸"), file("海岸/图包")])).toBe("海岸");
  expect(batchTitle([file("B/01"), file("A"), file("A/视频")])).toBe("A、B");
});
