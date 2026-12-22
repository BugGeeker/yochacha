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
  if (t.phase === "packing" && t.total > 0 && t.done === t.total)
    return translate("正在清理");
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

export type Sample = { done: number; time: number; speed?: number };

export function sampleProgress(
  last: Sample | undefined,
  done: number,
  time: number,
): Sample {
  if (
    !last ||
    time <= last.time ||
    time - last.time >= 5000 ||
    done < last.done
  )
    return { done, time };
  // Include polls without a new commit in the next sample's elapsed time.
  if (done === last.done) return last;
  const rate = ((done - last.done) * 1000) / (time - last.time);
  return {
    done,
    time,
    speed: last.speed ? 0.7 * last.speed + 0.3 * rate : rate,
  };
}
