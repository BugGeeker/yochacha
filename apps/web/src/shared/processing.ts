import type { Processing } from "@yochacha/api-client";
import { translate as t } from "../locale";
export const qualities = {
  high: "高画质",
  balanced: "均衡",
  small: "节省空间",
};
export const imageFormats = { original: "原图", avif: "AVIF", webp: "WebP" };
export const videoFormats = { original: "原文件", h264: "H.264", av1: "AV1" };
export function processingSummary({ image, video }: Processing) {
  const parts = [];
  if (image)
    parts.push(
      [
        t(imageFormats[image.format]),
        image.maxWidth ? image.maxWidth + " px" : null,
        image.quality ? t("画质") + " " + image.quality : null,
      ]
        .filter(Boolean)
        .join(" · "),
    );
  if (video)
    parts.push(
      [
        t(videoFormats[video.format]),
        video.resolution ? video.resolution + "p" : null,
        video.format !== "original" && video.quality
          ? t(qualities[video.quality])
          : null,
      ]
        .filter(Boolean)
        .join(" · "),
    );
  return parts.join("　/　");
}
