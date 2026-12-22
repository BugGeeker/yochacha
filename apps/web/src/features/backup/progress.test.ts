import { expect, test, vi } from "vitest";
import { remaining } from "../../shared/format";
import { progress, sampleProgress } from "./progress";

vi.mock("../../locale", async () => {
  const { localize } = await import("../../messages");
  return {
    translate: (key: string, params?: Record<string, number | string>) =>
      localize("zh-CN", key, params),
  };
});

test("backup ETA rounds up, carries units and keeps hours above 24", () => {
  const speed = 13 << 20;
  const estimate = (seconds: number) => remaining(speed, speed * seconds);
  expect(estimate(43031)).toBe("13.0 MB/秒 · 约 11 小时 57 分 11 秒");
  expect(estimate(59)).toContain("约 59 秒");
  expect(estimate(59.1)).toContain("约 1 分 0 秒");
  expect(estimate(3599.5)).toContain("约 1 小时 0 分 0 秒");
  expect(estimate(90000)).toContain("约 25 小时 0 分 0 秒");
  expect(estimate(0)).toBe("");
  expect(remaining(0, 1)).toBe("");
});

test("fully packed is still cleaning up until the server publishes the archive", () => {
  const task = {
    kind: "browser",
    phase: "packing",
    total: 100,
    done: 100,
    updated: 0,
    id: "test",
    error: null,
  } as const;
  expect(progress(task)).toBe("正在清理");
  expect(progress({ ...task, done: 99 })).toContain("正在打包");
  expect(progress({ ...task, phase: "ready" })).toContain("已就绪");
});

test("unchanged counters do not inflate the rate, long stalls clear it", () => {
  const start = sampleProgress(undefined, 0, 0);
  const idle = sampleProgress(start, 0, 900);
  const first = sampleProgress(idle, 1800, 1800);
  expect(first.speed).toBe(1000);
  const second = sampleProgress(first, 3600, 2700);
  expect(second.speed).toBe(1300);
  expect(sampleProgress(second, 3600, 7800).speed).toBeUndefined();
  expect(sampleProgress(second, 0, 2900).speed).toBeUndefined();
});
