export function mergeTags(existing: readonly string[], text: string) {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of [...existing, ...text.split(/[,，\n\r]/u)]) {
    const tag = item.trim();
    // 与 SQLite NOCASE 一致，折叠 ASCII 字母。
    const key = tag.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
    if (tag && !seen.has(key)) {
      seen.add(key);
      out.push(tag);
    }
  }
  return out;
}
