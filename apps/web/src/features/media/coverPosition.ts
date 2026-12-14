import { type Card } from "@yochacha/api-client";
// object-position 的百分比作用于溢出的长度，先将焦点换算成裁框起点。
export function coverPosition(
  card: Pick<Card, "width" | "height" | "coverFocus">,
  aspect: number,
) {
  const { coverFocus: focus, width, height } = card;
  if (
    !focus ||
    !width ||
    !height ||
    !(aspect > 0) ||
    !focus.every(Number.isFinite)
  )
    return "50% 50%";
  const ratio = (aspect * height) / width;
  const align = (focus: number, visible: number) =>
    visible >= 0.999
      ? "50%"
      : Math.min(1, Math.max(0, (focus - visible / 2) / (1 - visible))) * 100 +
        "%";
  return align(focus[0], ratio) + " " + align(focus[1], 1 / ratio);
}
