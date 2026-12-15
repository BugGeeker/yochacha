import { afterEach, expect, it, vi } from "vitest";
import type { Status } from "@yochacha/api-client";
import {
  applySkinTone,
  chooseSkinTone,
  skinTone,
  skinToneError,
  toneVersion,
} from "./skinTone";

const save = vi.hoisted(() => vi.fn());
vi.mock("./features/account/language", () => ({ setSkinTone: save }));

function user(id: string, tone: Status["skinTone"]): Status {
  return { user: { id, step: "ready" }, skinTone: tone } as Status;
}
afterEach(() => {
  applySkinTone();
  save.mockReset();
});

it("缺少个人偏好或未完成登录时默认关闭，不继承其他账号的选项", () => {
  applySkinTone(user("A", "sakura"));
  applySkinTone(user("B", undefined));
  expect(skinTone.value).toBe("off");
  applySkinTone(user("B", "natural"));
  applySkinTone();
  expect(skinTone.value).toBe("off");
});
it("回到前台时的旧响应不会覆盖新选择，关闭后跨设备同步", async () => {
  applySkinTone(user("A", "peach"));
  const ticket = toneVersion();
  await chooseSkinTone("off");
  applySkinTone(user("A", "peach"), ticket);
  expect(skinTone.value).toBe("off");
  applySkinTone(user("A", "natural"));
  expect(skinTone.value).toBe("natural");
});
it("快速切换时串行保存最新选择，失败时回到最后一次成功的选项", async () => {
  applySkinTone(user("A", "peach"));
  let done!: () => void;
  save
    .mockReturnValueOnce(
      new Promise<void>((r) => {
        done = r;
      }),
    )
    .mockRejectedValueOnce(Error("offline"));
  const first = chooseSkinTone("natural");
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  await chooseSkinTone("sakura");
  await chooseSkinTone("off");
  done();
  await first;
  expect(save.mock.calls.map(([arg]) => arg.body.skinTone)).toEqual([
    "natural",
    "off",
  ]);
  expect(skinTone.value).toBe("natural");
  expect(skinToneError.value).toBe(true);
});
it("登出清空偏好，旧账号迟到的失败不影响新账号", async () => {
  applySkinTone(user("A", "off"));
  let fail!: () => void;
  save.mockReturnValueOnce(
    new Promise<void>((_, reject) => {
      fail = reject;
    }),
  );
  const saving = chooseSkinTone("peach");
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  applySkinTone();
  expect(skinTone.value).toBe("off");
  applySkinTone(user("B", "sakura"));
  fail();
  await saving;
  expect(skinTone.value).toBe("sakura");
  expect(skinToneError.value).toBe(false);
});
