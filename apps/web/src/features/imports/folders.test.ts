import { expect, it } from "vitest";
import { groupFiles, parseFolder } from "./folders";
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
