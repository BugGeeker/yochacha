import { afterEach, expect, it, vi } from "vitest";
import { effectScope } from "vue";
import * as api from "@yochacha/api-client";
import { useLoginPow } from "./useLoginPow";

const credentials = { username: "user", password: "secret" };
function fixture() {
  const challenge = {
    salt: "test",
    target: "target",
    limit: 8,
    signature: "sig",
    tick: 0,
    expires: Math.floor(Date.now() / 1000) + 300,
  };
  const get = vi.spyOn(api, "getLoginChallenge").mockResolvedValue(challenge);
  const login = vi
    .spyOn(api, "login")
    .mockRejectedValue(new api.ApiError(410, "expired", "pow_expired"));
  const terminate = vi.fn();
  const sent = vi.fn();
  vi.stubGlobal(
    "Worker",
    class {
      terminate = terminate;
      onmessage?: (event: { data: number }) => void;
      postMessage(value: unknown) {
        sent(value);
        setTimeout(() => this.onmessage?.({ data: 3 }), 10);
      }
    },
  );
  const scope = effectScope();
  const pow = scope.run(useLoginPow)!;
  return { get, login, terminate, sent, scope, pow };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("shares one expiry retry between a stale precomputation and the server", async () => {
  vi.useFakeTimers();
  const { pow, get, login, sent, scope } = fixture();
  pow.warm();
  pow.warm();
  await vi.advanceTimersByTimeAsync(301_000);
  expect(get).toHaveBeenCalledTimes(1);
  expect(sent.mock.calls[0]?.[0]).not.toHaveProperty("password");
  const failed = expect(pow.signIn(credentials)).rejects.toMatchObject({
    code: "pow_expired",
  });
  await vi.advanceTimersByTimeAsync(20);
  await failed;
  expect(get).toHaveBeenCalledTimes(2);
  expect(login).toHaveBeenCalledTimes(1);
  scope.stop();
});

it("cancels the solver on leaving the form and ignores its late result", async () => {
  vi.useFakeTimers();
  const { pow, terminate, login, scope } = fixture();
  const failed = expect(pow.signIn(credentials)).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(1);
  scope.stop();
  await vi.advanceTimersByTimeAsync(20);
  await failed;
  expect(terminate).toHaveBeenCalled();
  expect(login).not.toHaveBeenCalled();
});

it("times out without sending credentials or retrying on each keypress", async () => {
  vi.useFakeTimers();
  const { pow, get, login, scope } = fixture();
  get.mockImplementation(
    (signal) =>
      new Promise((_, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason));
      }),
  );
  pow.warm();
  await vi.advanceTimersByTimeAsync(10_001);
  pow.warm();
  expect(get).toHaveBeenCalledTimes(1);
  const failed = expect(pow.signIn(credentials)).rejects.toThrow(
    "登录验证超时",
  );
  await vi.advanceTimersByTimeAsync(10_001);
  await failed;
  expect(get).toHaveBeenCalledTimes(2);
  expect(login).not.toHaveBeenCalled();
  scope.stop();
});

it.each([-3600, 3600])(
  "ignores device clock changes of %i seconds and surfaces server clock errors without retry",
  async (delta) => {
    vi.useFakeTimers();
    const { pow, get, login, scope } = fixture();
    pow.warm();
    await vi.advanceTimersByTimeAsync(20);
    vi.setSystemTime(Date.now() + delta * 1000);
    const skew = new api.ApiError(409, "clock changed", "pow_clock_skew");
    login.mockRejectedValueOnce(skew);
    const result = expect(pow.signIn(credentials)).rejects.toBe(skew);
    await vi.advanceTimersByTimeAsync(20);
    await result;
    expect(get).toHaveBeenCalledTimes(1);
    expect(login).toHaveBeenCalledTimes(1);
    scope.stop();
  },
);

it("preserves the challenge endpoint's error without sending credentials", async () => {
  vi.useFakeTimers();
  const { pow, get, login, scope } = fixture();
  const problem = new api.ApiError(409, "clock changed", "pow_clock_skew");
  get.mockRejectedValueOnce(problem);
  await expect(pow.signIn(credentials)).rejects.toBe(problem);
  expect(login).not.toHaveBeenCalled();
  scope.stop();
});

it("solves one stronger signed challenge and stops on further upgrades", async () => {
  vi.useFakeTimers();
  const { pow, login, get, sent, scope } = fixture();
  const upgrade = (limit: number) =>
    new api.ApiError(409, "upgrade", "pow_upgrade", undefined, undefined, {
      limit,
      salt: "new",
      target: "test",
      signature: "sig",
      tick: 1,
      expires: 10,
    });
  const last = upgrade(32);
  login.mockRejectedValueOnce(upgrade(16)).mockRejectedValueOnce(last);
  const result = expect(pow.signIn(credentials)).rejects.toBe(last);
  await vi.advanceTimersByTimeAsync(50);
  await result;
  expect(get).toHaveBeenCalledTimes(1);
  expect(sent).toHaveBeenCalledTimes(2);
  expect(sent.mock.calls[1]?.[0]).toEqual({
    salt: "new",
    target: "test",
    limit: 16,
  });
  expect(login.mock.calls[1]?.[0].body.proof.challenge.signature).toBe("sig");
  scope.stop();
});

it("allows one new upgrade when the stronger proof expired", async () => {
  vi.useFakeTimers();
  const { pow, login, get, sent, scope } = fixture();
  const stronger = new api.ApiError(
    409,
    "upgrade",
    "pow_upgrade",
    undefined,
    undefined,
    {
      limit: 32,
      salt: "new",
      target: "test",
      signature: "sig",
      tick: 1,
      expires: 10,
    },
  );
  const expired = new api.ApiError(410, "expired", "pow_expired");
  login
    .mockRejectedValueOnce(stronger)
    .mockRejectedValueOnce(expired)
    .mockRejectedValueOnce(stronger)
    .mockRejectedValueOnce(expired);
  const result = expect(pow.signIn(credentials)).rejects.toBe(expired);
  await vi.advanceTimersByTimeAsync(100);
  await result;
  expect(get).toHaveBeenCalledTimes(2);
  expect(login).toHaveBeenCalledTimes(4);
  expect(sent.mock.calls.map(([proof]) => proof.limit)).toEqual([8, 32, 8, 32]);
  scope.stop();
});

it("does not resubmit credentials after a rate limit", async () => {
  vi.useFakeTimers();
  const { pow, login, scope } = fixture();
  const wait = new api.ApiError(429, "wait", "login_wait", undefined, 4);
  login.mockRejectedValueOnce(wait);
  const result = expect(pow.signIn(credentials)).rejects.toBe(wait);
  await vi.advanceTimersByTimeAsync(5000);
  await result;
  expect(login).toHaveBeenCalledTimes(1);
  scope.stop();
});

it("honors a prefetched Retry-After without requesting another challenge or submitting credentials", async () => {
  vi.useFakeTimers();
  const { pow, get, login, scope } = fixture();
  const busy = new api.ApiError(429, "busy", "login_busy", "original", 5);
  get.mockRejectedValueOnce(busy);
  pow.warm();
  await vi.advanceTimersByTimeAsync(2200);
  await expect(pow.signIn(credentials)).rejects.toMatchObject({
    code: "login_busy",
    retryAfter: 3,
    requestId: "original",
  });
  expect(get).toHaveBeenCalledTimes(1);
  expect(login).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(2800);
  const next = new api.ApiError(409, "clock", "pow_clock_skew");
  get.mockRejectedValueOnce(next);
  await expect(pow.signIn(credentials)).rejects.toBe(next);
  expect(get).toHaveBeenCalledTimes(2);
  scope.stop();
});

it("allows new precomputation after a submission shared a failed prefetch", async () => {
  vi.useFakeTimers();
  const { pow, get, login, scope } = fixture();
  get.mockRejectedValueOnce(new TypeError("offline"));
  pow.warm();
  await expect(pow.signIn(credentials)).rejects.toThrow("offline");
  pow.warm();
  await vi.advanceTimersByTimeAsync(20);
  expect(get).toHaveBeenCalledTimes(2);
  expect(login).not.toHaveBeenCalled();
  scope.stop();
});
