import { it, expect } from "vitest";
import { videoName, videoDuration } from "./videoCaption";

it("视频标题保留中间的句点，仅移除扩展名", () => {
  expect(videoName("冬日.第二期.MP4")).toBe("冬日.第二期");
  expect(videoName("冬日")).toBe("冬日");
  expect(videoName(".片段")).toBe(".片段");
});

it("视频时长预留两位分秒，长视频显示小时", () => {
  expect(videoDuration(9.1)).toBe("00:09");
  expect(videoDuration(3599)).toBe("59:59");
  expect(videoDuration(3663)).toBe("1:01:03");
  expect(videoDuration(null)).toBe("");
  expect(videoDuration(Infinity)).toBe("");
});
