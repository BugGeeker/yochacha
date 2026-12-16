import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { posix as path, relative } from "node:path";
import ts from "typescript";

const read = (file) => readFileSync(file, "utf8");
const problems = new Set();
const graph = new Map();
const modules = new Map();
const adapters = {
  fetch: [
    "apps/web/src/features/media/worker.ts",
    "apps/web/src/features/media/readingImages.ts",
    "packages/api-client/src/runtime/request.ts",
  ],
  EventSource: ["packages/api-client/src/adapters/events.ts"],
  XMLHttpRequest: [],
};
const publicFeatures = new Set([
  "backup/BackupPanel.vue",
  "creators/CreditsField.vue",
  "creators/ProfileAvatar.vue",
  "media/coverPosition.ts",
  "media/distribution.ts",
  "media/variants.ts",
  "media/videoCaption.ts",
  "media/listImages.ts",
  "media/useRetainedImages.ts",
  "media/ReadingImage.vue",
  "media/toneVideo.ts",
  "media/useReadingImage.ts",
  "media/useMediaVariants.ts",
]);
function checkDependency(root, spec) {
  if (
    root.startsWith("packages/") &&
    /^@yochacha\/(api|web|e2e)(\/|$)/.test(spec)
  )
    problems.add(root + " 不得依赖应用 " + spec);
  if (
    root === "packages/api-client" &&
    /^(vue($|-|\/)|@vue\/|@yochacha\/(ui|hooks))/.test(spec)
  )
    problems.add("客户端不得依赖 " + spec);
}
for (const root of [
  "apps/web",
  ...readdirSync("packages").map((n) => "packages/" + n),
]) {
  const manifest = JSON.parse(read(root + "/package.json"));
  for (const dep of Object.keys({
    ...manifest.dependencies,
    ...manifest.devDependencies,
    ...manifest.peerDependencies,
  }))
    checkDependency(root, dep);
  if (!readdirSync(root).includes("src")) continue;
  modules.set(manifest.name, root + "/src/index.ts");
  for (const file of readdirSync(root + "/src", { recursive: true })) {
    if (/\.(ts|vue)$/.test(file)) graph.set(root + "/src/" + file, new Set());
  }
}

const featurePath = (file) =>
  file.match(/^apps\/web\/src\/features\/(.+)$/)?.[1];
for (const [file, edges] of graph) {
  const root = file.split("/src/")[0];
  const fail = (message) => problems.add(file + " " + message);
  function dependency(spec) {
    checkDependency(root, spec);
    const name = spec.split("/").slice(0, 2).join("/");
    if (modules.has(name) && name !== spec) fail("请使用包公共入口 " + name);
    let dest = modules.get(spec);
    if (spec.startsWith(".")) {
      const base = path.join(path.dirname(file), spec);
      if (!base.startsWith(root + "/src/"))
        return fail("禁止相对路径跨包引用 " + spec);
      if (base.endsWith(".css")) return;
      if (base.endsWith(".json")) {
        JSON.parse(read(base));
        return;
      }
      dest = [base, base + ".ts", base + "/index.ts"].find((p) => graph.has(p));
      if (!dest) return fail("无法解析 " + spec);
    }
    if (!dest) return;
    const source = featurePath(file),
      target = featurePath(dest);
    if (
      source &&
      target &&
      source.split("/")[0] !== target.split("/")[0] &&
      !publicFeatures.has(target)
    )
      fail("禁止跨业务引用私有实现 " + target);
    edges.add(dest);
  }
  const text = read(file);
  const source = file.endsWith(".vue")
    ? [...text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)]
        .map((m) => m[1])
        .join("\n")
    : text;
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) dependency(node.moduleSpecifier.text);
    }
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
      dependency(node.argument.literal.text);
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword
    ) {
      if (ts.isStringLiteralLike(node.arguments[0]))
        dependency(node.arguments[0].text);
      else fail("动态导入需使用显式路径");
    }
    if (
      ts.isIdentifier(node) &&
      Object.hasOwn(adapters, node.text) &&
      !adapters[node.text].includes(file)
    )
      fail("请使用客户端或传输适配器 " + node.text);
    if (node.kind === ts.SyntaxKind.AnyKeyword) fail("禁止显式 any");
    ts.forEachChild(node, visit);
  }
  visit(
    ts.createSourceFile(
      file,
      source,
      ts.ScriptTarget.Latest,
      false,
      ts.ScriptKind.TS,
    ),
  );
}
const done = new Set(),
  stack = [];
function walk(file) {
  if (stack.includes(file))
    return problems.add(
      "循环依赖 " + [...stack.slice(stack.indexOf(file)), file].join(" → "),
    );
  if (done.has(file)) return;
  stack.push(file);
  for (const next of graph.get(file)) walk(next);
  stack.pop();
  done.add(file);
}
for (const file of graph.keys()) walk(file);

const metadata = JSON.parse(
  execFileSync(
    "cargo",
    ["metadata", "--format-version", "1", "--no-deps", "--offline", "--locked"],
    { encoding: "utf8" },
  ),
);
for (const pkg of metadata.packages) {
  if (!relative(process.cwd(), pkg.manifest_path).startsWith("crates/"))
    continue;
  for (const dep of pkg.dependencies)
    if (dep.path && relative(process.cwd(), dep.path).startsWith("apps/"))
      problems.add(pkg.name + " 不得依赖应用 " + dep.name);
}
if (problems.size) {
  console.error([...problems].join("\n"));
  process.exitCode = 1;
} else
  console.log(
    "依赖检查通过，" +
      graph.size +
      " 个前端模块、" +
      metadata.packages.length +
      " 个 Rust 包",
  );
