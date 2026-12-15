import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(path, "utf8");
const version = read("Cargo.toml").match(
  /^\[workspace\.package\]\s*\n(?:[^\[]*?)^version\s*=\s*"([0-9]+\.[0-9]+\.[0-9]+)"/m,
)?.[1];
if (!version) throw Error("Missing workspace.package.version in Cargo.toml");

const api = JSON.parse(read("packages/api-client/openapi.json")).info.version;
if (api !== version) {
  console.error(
    `OpenAPI info.version=${api}, Cargo.toml=${version}. Run pnpm api:generate && pnpm api:check and commit the generated files.`,
  );
  process.exitCode = 1;
}
// 本地补丁也没有 source，只有工作区成员跟随产品版本。
const { packages } = JSON.parse(
  execFileSync(
    "cargo",
    ["metadata", "--format-version", "1", "--no-deps", "--offline", "--locked"],
    { encoding: "utf8" },
  ),
);
const workspace = new Set(packages.map((pkg) => pkg.name));
for (const block of read("Cargo.lock").split("[[package]]").slice(1)) {
  if (/^source = /m.test(block)) continue;
  const name = block.match(/^name = "([^"]+)"/m)?.[1];
  if (!workspace.delete(name)) continue;
  const locked = block.match(/^version = "([^"]+)"/m)?.[1];
  if (locked !== version) {
    console.error(
      `Cargo.lock ${name}=${locked}, expected ${version}. Run cargo metadata --format-version=1 and commit Cargo.lock.`,
    );
    process.exitCode = 1;
  }
}
if (workspace.size) {
  throw Error(
    "Missing workspace packages in Cargo.lock: " + [...workspace].join(", "),
  );
}
