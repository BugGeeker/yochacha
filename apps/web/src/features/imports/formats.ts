import type { Entry, Source } from "./sources";

// File.type and the extension are hints supplied by the OS. The API checks
// the signature again before accepting bytes, and probes codecs server-side.
export function identify(bytes: Uint8Array) {
  const head = String.fromCharCode(...bytes.subarray(0, 256));
  if (head.startsWith("\xff\xd8\xff")) return "JPEG";
  if (head.startsWith("\x89PNG\r\n\x1a\n")) return "PNG";
  if (head.startsWith("%PDF-")) return "PDF";
  if (head.startsWith("GIF8")) return "GIF";
  if (head.startsWith("RIFF") && head.slice(8, 12) === "WEBP") return "WebP";
  if (head.startsWith("\x1a\x45\xdf\xa3"))
    return head.includes("matroska") ? "MKV" : "WebM";
  if (head.slice(4, 8) !== "ftyp") return;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const declared = view.getUint32(0);
  if (declared === 1 && bytes.length < 16) return;
  const start = declared === 1 ? 16 : 8;
  const size =
    declared === 1 ? Number(view.getBigUint64(8)) : declared || bytes.length;
  const end = Math.min(size, bytes.length, 4096);
  if (end < start + 8) return;
  const brands: string[] = [];
  for (let i = start; i + 4 <= end; i += 4) {
    if (i === start + 4) continue;
    const value = String.fromCharCode(...bytes.subarray(i, i + 4));
    if (value === "avif" || value === "avis") return "AVIF";
    brands.push(value);
  }
  const major = brands[0]!;
  if (["heic", "heix", "mif1", "msf1"].includes(major)) return;
  if (major === "qt  ") return "MOV";
  if (
    brands.some((brand) =>
      [
        "isom",
        "iso2",
        "iso3",
        "iso4",
        "iso5",
        "iso6",
        "iso7",
        "iso8",
        "iso9",
        "mp41",
        "mp42",
        "avc1",
        "M4V ",
        "dash",
        "MSNV",
        "av01",
      ].includes(brand),
    )
  )
    return "MP4";
}
async function inspect(source: Source): Promise<Entry | undefined> {
  const format = identify(
    new Uint8Array(await source.file.slice(0, 4096).arrayBuffer()),
  );
  if (!format) return;
  const kind =
    format === "PDF"
      ? "pdf"
      : ["MKV", "MOV", "MP4", "WebM"].includes(format)
        ? "video"
        : "image";
  return { ...source, format, kind };
}
export async function inspectFiles(sources: Source[], signal: AbortSignal) {
  const files: Entry[] = [];
  for (let i = 0; i < sources.length; i += 16) {
    signal.throwIfAborted();
    for (const file of await Promise.all(sources.slice(i, i + 16).map(inspect)))
      if (file) files.push(file);
  }
  return files;
}
export function formatCounts(files: Entry[], kind: Entry["kind"]) {
  const counts = new Map<string, number>();
  for (const entry of files)
    if (entry.kind === kind)
      counts.set(entry.format, (counts.get(entry.format) ?? 0) + 1);
  return Array.from(counts, ([format, n]) => format + " × " + n).join(" · ");
}
