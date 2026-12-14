import { distributed } from "./distribution";
import {
  playback as versions,
  variantUrl,
  type Card,
  type Variant,
} from "@yochacha/api-client";
// 大原图和动图保留原生渐进加载，不额外持有整份编码数据。
export const streamOriginal = (v?: Variant) =>
  v?.purpose === "original" &&
  (v.size > 4 * 1024 * 1024 || v.mime === "image/gif");
export const mediaUrl = (card: Card, version: string) =>
  distributed(
    variantUrl({
      id: card.cover ?? card.id,
      version,
      query: { grant: card.grant ?? undefined },
    }),
  );
export type ImageQuality = "optimized" | "original";
export async function playback(
  c: Card,
  signal: AbortSignal,
  quality: ImageQuality = "optimized",
): Promise<Variant[]> {
  const { items } = await versions(
    { id: c.id, query: { grant: c.grant ?? undefined } },
    signal,
  );
  if (c.kind === "image") {
    const original = items.find((v) => v.purpose === "original");
    const display = items.find((v) => v.purpose === "display");
    const reading = items.find((v) => v.purpose === "reading");
    const ordered =
      quality === "original"
        ? [original, display, reading]
        : [display, reading, original];
    const large =
      original?.mime === "image/jpeg" && original.size >= 512 * 1024;
    const choices = ordered.filter(
      (v): v is Variant =>
        !!v && !(quality === "optimized" && large && v === original),
    );
    // 原件已回收时使用完整显示版。旧图补算期间，优化模式先显示缩略图。
    if (!choices.length && c.thumbnail)
      return [
        { id: c.thumbnail, purpose: "thumb", mime: "image/webp", size: 0 },
      ];
    return choices.slice(0, 2);
  }
  const av1 = document
    .createElement("video")
    .canPlayType('video/mp4; codecs="av01.0.05M.08"');
  const order = av1 ? ["av1", "h264", "original"] : ["h264", "av1", "original"];
  return order.flatMap((k) => items.filter((i) => i.purpose === k));
}
