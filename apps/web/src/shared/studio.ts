import type { Studio, CreditInput } from "@yochacha/api-client";

// Match SQLite NOCASE, including its ASCII-only case folding.
export const directoryKey = (name: string) =>
  name.trim().replace(/[A-Z]/g, (s) => s.toLowerCase());

export function studioInput(name: string, studios: Studio[]) {
  const key = directoryKey(name);
  if (!key) return { studioId: null };
  const match = studios.find((s) => directoryKey(s.name) === key);
  return match ? { studioId: match.id } : { studio: name.trim() };
}

// Build once per batch, including when thousands of files share the same creator.
export function creditResolver(
  options: readonly { name: string; id: string }[],
) {
  const ids = new Map(options.map((c) => [directoryKey(c.name), c.id]));
  return (names: string[]): CreditInput[] =>
    names
      .map((n) => n.trim())
      .filter(Boolean)
      .map((name) => {
        const id = ids.get(directoryKey(name));
        return id ? { id } : name;
      });
}
