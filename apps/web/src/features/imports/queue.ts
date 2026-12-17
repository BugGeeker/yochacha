import {
  ApiError,
  abortImport,
  uploadAsset,
  commitImport,
  type Batch,
} from "@yochacha/api-client";
import type { Ref } from "vue";
import type { Entry } from "./sources";
// A concurrent cancellation or a lost commit response can leave no open
// batch to abort. Close the dialog without retrying the import.
export async function discardBatch(batch: string) {
  try {
    await abortImport({ batch });
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 404 && e.code === "missing"))
      throw e;
  }
}

export async function uploadPending(
  batch: Batch,
  entries: Entry[],
  done: Ref<number>,
  current: Ref<string>,
  signal: AbortSignal,
) {
  if (batch.state !== "open") return;
  while (done.value < entries.length) {
    const i = done.value,
      entry = entries[i]!,
      asset = batch.items[i];
    if (!asset || "scanIndex" in entry) throw Error("导入批次与文件不匹配");
    current.value = entry.file.name;
    await uploadAsset({ batch: batch.id, asset, body: entry.file }, signal);
    done.value++;
  }
  await commitImport({ batch: batch.id }, signal);
}
