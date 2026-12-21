import { translate } from "../../locale";
import type { Task } from "@yochacha/api-client";
import { bytes } from "../../shared/format";
export const phases = {
  snapshot: "正在建立快照",
  packing: "正在打包",
  ready: "已就绪",
  upload: "等待续传",
  preview: "等待确认",
  maintenance: "正在暂停业务",
  unpacking: "正在恢复",
  checking: "正在校验",
  switching: "正在切换",
  done: "已完成",
  failed: "未完成",
  cancelled: "已取消",
};
export const kinds = {
  browser: "后台导出",
  server: "服务器备份",
  stream: "实时导出",
  upload: "备份上传",
  restore: "整库恢复",
};
export function progress(t: Task) {
  const count =
    t.phase === "snapshot" || t.phase === "checking" || t.phase === "switching";
  return (
    translate(phases[t.phase]) +
    (t.total
      ? " · " +
        (count
          ? t.done + " / " + t.total
          : bytes(t.done) + " / " + bytes(t.total))
      : "")
  );
}
