// 仅预压缩构建产物。媒体和 API 响应不经过这一步。
import { readdir, readFile, writeFile } from "node:fs/promises";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";
const dir = new URL("./dist/assets/", import.meta.url);
for (const file of await readdir(dir)) {
  if (!/\.(css|js)$/.test(file)) continue;
  const bytes = await readFile(new URL(file, dir));
  if (bytes.length < 1024) continue;
  await writeFile(new URL(file + ".gz", dir), gzipSync(bytes, { level: 9 }));
  await writeFile(
    new URL(file + ".br", dir),
    brotliCompressSync(bytes, {
      params: {
        [constants.BROTLI_PARAM_QUALITY]: 9,
        [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
      },
    }),
  );
}
