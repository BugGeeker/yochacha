import type { Card } from "@yochacha/api-client";
import { directOrigin, mediaUrl } from "./variants";

export function listImageId(card: Card, grid = true) {
  return grid || card.kind !== "image" ? card.thumbnail : card.mainImage;
}
// Match .reader's CSS cap during preloading, before layout is available.
export const readingPixels = (
  width = window.innerWidth,
  dpr = window.devicePixelRatio,
) => Math.ceil(Math.min(width, 920) * Math.max(1, dpr || 1));

export function listImageUrl(card: Card, grid = true, pixels?: number) {
  const id = listImageId(card, grid);
  if (!id) return "";
  // CDN tickets address an immutable version. Never pass a transformed
  // request through a worker which might return the original bytes.
  const adaptive =
    !grid &&
    card.kind === "image" &&
    (card.width ?? 0) >= 1280 &&
    (pixels ?? readingPixels()) <= 960 &&
    directOrigin();
  return mediaUrl(card, id, adaptive ? 960 : undefined);
}
