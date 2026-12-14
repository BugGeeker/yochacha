import { ref } from "vue";
import {
  startUpload,
  uploadStatus,
  uploadChunk,
  finishUpload,
} from "@yochacha/api-client";
import { translate } from "../../locale";
import { bytes } from "../../shared/format";
const chunk = 4 * 1024 * 1024;
async function digest(data: ArrayBuffer) {
  const hash = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hash), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
export function useBackupUpload(
  token: () => string | undefined,
  signal: AbortSignal,
) {
  const percent = ref(0),
    hint = ref("");
  async function upload(file: File, password: string, resume?: string) {
    if (!crypto.subtle) throw Error("完整性校验需要 HTTPS 或本机访问");
    const hashes: string[] = [];
    try {
      for (let start = 0; start < file.size; start += chunk) {
        signal.throwIfAborted();
        hint.value = translate("正在识别文件 · ") + bytes(file.size);
        hashes.push(
          await digest(await file.slice(start, start + chunk).arrayBuffer()),
        );
        percent.value = Math.min(
          100,
          Math.floor(((start + chunk) * 100) / file.size),
        );
      }
      const identity = await digest(
        new TextEncoder().encode(hashes.join("")).buffer,
      );
      const setupToken = token();
      const t = await startUpload(
        { setupToken, body: { identity, password, size: file.size, resume } },
        signal,
      );
      if (t.chunkSize !== chunk) throw Error("请刷新页面后重试");

      hint.value = translate("正在核对服务器已接收的分块");
      const prior = await uploadStatus({ id: t.id, setupToken }, signal);
      const accepted = new Set(prior.accepted);
      let done = prior.done;
      const begin = performance.now();
      for (const [i, hash] of hashes.entries()) {
        if (accepted.has(i)) continue;
        const part = file.slice(i * chunk, (i + 1) * chunk);
        const speed =
          ((done - prior.done) * 1000) / Math.max(performance.now() - begin, 1);
        percent.value = Math.floor((done * 100) / file.size);
        hint.value =
          translate("上传 ") +
          bytes(done) +
          " / " +
          bytes(file.size) +
          (speed
            ? " · " +
              bytes(speed) +
              translate("/秒 · 约 ") +
              Math.ceil((file.size - done) / speed) +
              translate(" 秒")
            : "");
        await uploadChunk(
          { id: t.id, idx: i, body: part, sha256: hash, setupToken },
          signal,
        );
        done += part.size;
      }
      percent.value = 100;
      hint.value = translate("正在验证完整备份");
      await finishUpload({ id: t.id, setupToken }, signal);
      return t.id;
    } finally {
      hint.value = "";
    }
  }
  return { upload, hint, percent };
}
