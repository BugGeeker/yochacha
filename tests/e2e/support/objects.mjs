import { join } from "node:path";
import { readdir } from "node:fs/promises";

export function objectPath(data, id) {
  const name = id.replaceAll("-", "");
  return join(data, "objects", name.slice(0, 3), name);
}

export async function objectFiles(data) {
  const root = join(data, "objects");
  return (await readdir(root, { recursive: true, withFileTypes: true }))
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name));
}
