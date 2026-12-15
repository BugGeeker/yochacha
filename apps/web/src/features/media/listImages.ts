import type { Card } from "@yochacha/api-client";
import { mediaUrl } from "./variants";

export function listImageId(card: Card, grid = true) {
  return grid || card.kind !== "image" ? card.thumbnail : card.mainImage;
}
export function listImageUrl(card: Card, grid = true) {
  const id = listImageId(card, grid);
  return id ? mediaUrl(card, id) : "";
}
