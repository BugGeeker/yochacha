import { distributed, downloadFile } from "./distribution";
import {
  playback as getPlayback,
  variantUrl,
  type Card,
  type Variant,
} from "@yochacha/api-client";
// 大原图和动图保留原生渐进加载，不额外持有整份编码数据。
export const streamMain = (v?: Variant) =>
  !!v && (v.size > 4 * 1024 * 1024 || v.mime === "image/gif");
export const directOrigin = () => distributed("") === "";
export function mediaUrl(card: Card, version: string, reading?: number) {
  const path = variantUrl({
    id: card.cover ?? card.id,
    version,
    query: { grant: card.grant ?? undefined, reading },
  });
  return card.grant ? path : distributed(path);
}
export async function playback(c: Card, signal: AbortSignal): Promise<Variant> {
  return getPlayback(
    { id: c.id, query: { grant: c.grant ?? undefined } },
    signal,
  );
}
export const originalUrl = (card: Card, version: string) =>
  variantUrl({
    id: card.id,
    version,
    query: { grant: card.grant ?? undefined },
  });
export function downloadMedia(card: Card, main: Variant) {
  const ext =
    (
      {
        "video/x-matroska": "mkv",
        "video/quicktime": "mov",
        "image/jpeg": "jpg",
      } as Record<string, string>
    )[main.mime] ??
    main.mime.split("/")[1]?.replace(/[^a-z0-9]/gi, "") ??
    "bin";
  const name = card.title
    .replace(/[\\/]/g, "-")
    .replace(/\.(?:jpe?g|webp|png|avif|gif|mov|mp4|m4v|mkv|webm|pdf)$/i, "")
    .slice(0, 120);
  return downloadFile(
    card.kind === "pdf" ? originalUrl(card, main.id) : mediaUrl(card, main.id),
    (name || "media") + "." + ext,
  );
}
