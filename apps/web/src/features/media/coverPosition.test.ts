import { expect, it } from "vitest";
import { coverPosition } from "./coverPosition";
it("按溢出方向取景，焦点靠边时不越界", () => {
  const image = {
    width: 400,
    height: 100,
    coverFocus: [0.25, 0.9] as [number, number],
  };
  expect(parseFloat(coverPosition(image, 1))).toBeCloseTo(100 / 6);
  expect(coverPosition(image, 4)).toBe("50% 50%");
  expect(coverPosition({ ...image, width: 20 }, 1)).toBe("50% 100%");
  expect(coverPosition({ ...image, coverFocus: null }, 1)).toBe("50% 50%");
  for (const x of [0, 1])
    for (const y of [0, 1]) {
      const coverFocus: [number, number] = [x, y];
      expect(coverPosition({ ...image, coverFocus }, 1)).toBe(
        x * 100 + "% 50%",
      );
      expect(coverPosition({ ...image, coverFocus, width: 10 }, 1)).toBe(
        "50% " + y * 100 + "%",
      );
    }
});
