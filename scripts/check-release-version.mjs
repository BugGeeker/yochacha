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
for (const block of read("Cargo.lock").split("[[package]]").slice(1)) {
  if (/^source = /m.test(block)) continue;
  const name = block.match(/^name = "([^"]+)"/m)?.[1];
  const locked = block.match(/^version = "([^"]+)"/m)?.[1];
  if (locked !== version) {
    console.error(
      `Cargo.lock ${name}=${locked}, expected ${version}. Run cargo metadata --format-version=1 and commit Cargo.lock.`,
    );
    process.exitCode = 1;
  }
}
