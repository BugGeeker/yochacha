import { translate } from "../../locale";
import type { JobStage, MemoryWait } from "@yochacha/api-client";

export const stageLabels = {
  reading: "读取源文件",
  waitingResources: "等待资源",
  decoding: "解码中",
  previews: "生成预览",
  encoding: "编码中",
  verifying: "校验中",
  writing: "写入中",
  ready: "已就绪待提交",
} satisfies Record<JobStage, string>;

export function memoryHint(wait: MemoryWait) {
  return translate(
    "等待内存，预计需要 {required} MiB，当前可分配 {available} MiB。",
    {
      required: wait.required,
      available: wait.available,
    },
  );
}
