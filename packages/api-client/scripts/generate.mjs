import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  readdirSync,
  rmSync,
  mkdirSync,
  cpSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import openapiTS, { astToString } from "openapi-typescript";

const root = fileURLToPath(new URL("..", import.meta.url));
const repo = join(root, "../..");
const work = mkdtempSync(join(tmpdir(), "yo-contract-"));
const check = process.argv.includes("--check");
const baseline = JSON.parse(
  readFileSync(join(root, "scripts/operations.json"), "utf8"),
);
// 只决定模块粒度。函数名、路径、参数和返回值仍全部由 Rust 导出。
function group(id, path) {
  if (
    [
      "getStatus",
      "health",
      "events",
      "lock",
      "logout",
      "renewSession",
      "restoreStatus",
    ].includes(id)
  )
    return "session";
  if (
    [
      "getShared",
      "saveFilter",
      "getFilter",
      "getGallery",
      "getCollection",
      "getCollectionPage",
      "listCreators",
      "profileImage",
    ].includes(id)
  )
    return "gallery";
  if (["variant", "playback", "mediaTickets", "thumbnailBatch"].includes(id))
    return "media";
  if (
    path.startsWith("/api/admin/backup") ||
    path.startsWith("/api/admin/restores") ||
    path.startsWith("/api/admin/libraries")
  )
    return "backups";
  if (path.startsWith("/api/favorites")) return "favorites";
  if (path.startsWith("/api/admin/")) return "settings";
  if (path.startsWith("/api/job")) return "jobs";
  if (path.startsWith("/api/fnos/")) return "fnos";
  if (path.startsWith("/api/imports")) return "imports";
  if (path.startsWith("/api/studios")) return "studios";
  if (path.startsWith("/api/creators")) return "creators";
  if (path.startsWith("/api/collections") || path.startsWith("/api/assets"))
    return "collections";
  return "account";
}
function emit(doc, dir) {
  const pending = new Map(
    baseline.map(([method, path, id]) => [method + " " + path, id]),
  );
  if (!pending.size || pending.size !== baseline.length)
    throw Error("操作清单缺失或重复");
  const ids = new Set();
  const modules = new Map();
  const entry = [
    "// 自动生成。请修改 Rust 接口并执行 pnpm api:generate。",
    'import type { components } from "./schema";',
  ];
  for (const schema of Object.keys(doc.components.schemas).sort())
    entry.push(
      "export type " + schema + ' = components["schemas"]["' + schema + '"];',
    );
  for (const [path, methods] of Object.entries(doc.paths)) {
    for (const [method, op] of Object.entries(methods)) {
      const id = op.operationId;
      const key = method.toUpperCase() + " " + path;
      if (!id || ids.has(id) || pending.get(key) !== id)
        throw Error("未匹配操作 " + key + " " + id);
      pending.delete(key);
      ids.add(id);
      const name = group(id, path);
      if (!modules.has(name)) {
        modules.set(name, [
          entry[0],
          'import type { operations } from "./schema";',
          'import {request, url} from "../runtime/request";',
        ]);
      }
      const lines = modules.get(name);
      const opType = 'operations["' + id + '"]';
      const params = op.parameters ?? [];
      const fields = params
        .filter((p) => p.in === "path")
        .map(
          (p) =>
            p.name + ": " + opType + '["parameters"]["path"]["' + p.name + '"]',
        );
      const query = params.some((p) => p.in === "query");
      if (query) {
        const required = params.some((p) => p.in === "query" && p.required);
        fields.push(
          (required ? "query: " : "query?: ") +
            opType +
            '["parameters"]["query"]',
        );
      }
      const content = op.requestBody?.content;
      const json = op.responses[200].content["application/json"];
      if (content)
        fields.push(
          "body: " +
            (content["application/json"]
              ? opType + '["requestBody"]["content"]["application/json"]'
              : "Blob"),
        );
      const setup = op.security?.some((scheme) => "setup" in scheme);
      const digest = params.some(
        (p) => p.in === "header" && p.name === "X-Chunk-SHA256",
      );
      if (setup) fields.push("setupToken?:string");
      if (digest) fields.push("sha256:string");
      const headers = [
        ...(setup
          ? ['...(input.setupToken?{"X-Setup-Token":input.setupToken}:{})']
          : []),
        ...(digest ? ['"X-Chunk-SHA256":input.sha256'] : []),
      ];
      const args = fields.length ? "input: {" + fields.join("; ") + "}" : "";
      const link = JSON.stringify(path)
        .replace(/\{(\w+)\}/g, '"+encodeURIComponent(String(input.$1))+"')
        .replace(/\+""$/, "");
      const target = query ? "url(" + link + ",input.query)" : link;
      if (!json) {
        lines.push(
          "export const " + id + "Url = (" + args + ") => " + target + ";",
        );
        continue;
      }
      const response =
        opType + '["responses"][200]["content"]["application/json"]';
      lines.push(
        "export const " +
          id +
          " = (" +
          args +
          (args ? ", " : "") +
          "signal?: AbortSignal) => request<" +
          response +
          '>("' +
          method.toUpperCase() +
          '", ' +
          target +
          ", " +
          (content ? "input.body" : "undefined") +
          ", signal" +
          (headers.length ? ",{" + headers.join(",") + "}" : "") +
          ");",
      );
    }
  }
  if (pending.size) throw Error("缺少接口 " + [...pending.keys()]);
  for (const [name, lines] of modules) {
    entry.push('export * from "./' + name + '";');
    writeFileSync(join(dir, name + ".ts"), lines.join("\n") + "\n");
  }
  writeFileSync(join(dir, "client.ts"), entry.join("\n") + "\n");
  console.log(ids.size + " 个操作，" + modules.size + " 个业务模块");
}
try {
  const output = execFileSync(
    "cargo",
    [
      "run",
      "--quiet",
      "--locked",
      "--offline",
      "--bin",
      "yochacha",
      "--",
      "openapi",
    ],
    {
      cwd: repo,
      encoding: "utf8",
      env: {
        ...process.env,
        YOCHACHA_DATA: join(work, "forbidden"),
        YOCHACHA_BIND: "invalid",
      },
    },
  );
  if (readdirSync(work).length) throw Error("离线导出产生了副作用");
  const doc = JSON.parse(output);
  const generated = "src/generated";
  mkdirSync(join(work, generated), { recursive: true });
  writeFileSync(
    join(work, "openapi.json"),
    JSON.stringify(doc, null, 2) + "\n",
  );
  emit(doc, join(work, generated));
  writeFileSync(
    join(work, generated, "schema.ts"),
    astToString(await openapiTS(doc, { alphabetize: true, arrayLength: true })),
  );
  if (check) {
    const entries = (dir) =>
      readdirSync(join(dir, generated), { recursive: true }).map((p) =>
        join(generated, p),
      );
    for (const file of new Set([
      "openapi.json",
      ...entries(work),
      ...entries(root),
    ])) {
      if (
        !readFileSync(join(root, file)).equals(readFileSync(join(work, file)))
      )
        throw Error(file + " 已过期，请执行 pnpm api:generate");
    }
  } else {
    rmSync(join(root, generated), { recursive: true, force: true });
    cpSync(work, root, { recursive: true });
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
