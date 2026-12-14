import { ref, readonly } from "vue";
import type { Card } from "@yochacha/api-client";
import { mediaUrl, type ImageQuality } from "./variants";

// 仅记录浏览器的画质偏好，不写入账号、媒体 ID 或图片内容。
const key = "yochacha.readingQuality";
const quality = ref<ImageQuality>("optimized");
const temporary = ref(false);
function apply(value: string | null) {
  quality.value = value === "original" ? "original" : "optimized";
}
try {
  apply(localStorage.getItem(key));
} catch {
  temporary.value = true;
}
window.addEventListener("storage", (e) => {
  if (e.key === key || e.key === null) apply(e.newValue);
});
function choose(value: ImageQuality) {
  quality.value = value;
  try {
    localStorage.setItem(key, value);
    temporary.value = false;
  } catch {
    temporary.value = true;
  }
}
// Video cards always use posters. A recycled original has no originalImage ID.
export function listImageId(card: Card, grid = true) {
  if (quality.value === "original")
    return card.originalImage ?? card.reading ?? card.thumbnail;
  return grid
    ? (card.thumbnail ?? card.reading)
    : (card.reading ?? card.thumbnail);
}
export function listImageUrl(card: Card, grid = true) {
  const version = listImageId(card, grid);
  return version ? mediaUrl(card, version) : "";
}
export function useReadingQuality() {
  return { quality: readonly(quality), choose, temporary: readonly(temporary) };
}
