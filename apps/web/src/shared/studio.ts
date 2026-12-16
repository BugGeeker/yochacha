import type { Studio } from "@yochacha/api-client";

// Match SQLite NOCASE, including its ASCII-only case folding.
export const directoryKey = (name: string) =>
  name.trim().replace(/[A-Z]/g, (s) => s.toLowerCase());

export function studioInput(name: string, studios: Studio[]) {
  const key = directoryKey(name);
  if (!key) return { studioId: null };
  const match = studios.find((s) => directoryKey(s.name) === key);
  return match ? { studioId: match.id } : { studio: name.trim() };
}
