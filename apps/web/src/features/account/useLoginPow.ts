import { withSessionCookie } from "../../shared/sessionCookie";
import { onScopeDispose } from "vue";
import {
  ApiError,
  getLoginChallenge,
  login,
  type Credentials,
  type LoginChallenge,
  type LoginProof,
} from "@yochacha/api-client";

// Match the server's five-minute lifetime without comparing device and server clocks.
const lifetimeMs = 300_000;
const failed = () => new Error("登录验证失败，请重试");

function solve(challenge: LoginChallenge, signal: AbortSignal) {
  return new Promise<LoginProof>((resolve, reject) => {
    signal.throwIfAborted();
    const worker = new Worker(new URL("./pow.worker.ts", import.meta.url), {
      type: "module",
      name: "login-pow",
    });
    const stop = () => {
      signal.removeEventListener("abort", cancel);
      worker.terminate();
    };
    const cancel = () => {
      stop();
      reject(failed());
    };
    signal.addEventListener("abort", cancel, { once: true });
    worker.onerror = worker.onmessageerror = cancel;
    worker.onmessage = ({ data }: MessageEvent<number | null>) => {
      stop();
      if (
        data === null ||
        !Number.isInteger(data) ||
        data < 0 ||
        data >= challenge.limit
      )
        reject(failed());
      else resolve({ challenge, number: data });
    };
    try {
      const { salt, target, limit } = challenge;
      worker.postMessage({ salt, target, limit });
    } catch {
      cancel();
    }
  });
}

async function prepare(
  controller: AbortController,
  replacement?: LoginChallenge,
) {
  const timer = setTimeout(
    () =>
      controller.abort(
        new Error("登录验证超时，请检查网络连接和设备负载后重试。"),
      ),
    replacement ? 30_000 : 10_000,
  );
  try {
    const challenge =
      replacement ?? (await getLoginChallenge(controller.signal));
    try {
      return await solve(challenge, controller.signal);
    } catch {
      throw failed();
    }
  } catch (error) {
    controller.signal.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export function useLoginPow() {
  let job:
    | {
        started: number;
        controller: AbortController;
        result: Promise<LoginProof>;
      }
    | undefined;
  let disposed = false;
  let warmed = false;
  let backoff: { until: number; error: ApiError } | undefined;

  function cancel() {
    job?.controller.abort();
    job = undefined;
    warmed = false;
    backoff = undefined;
  }
  onScopeDispose(() => {
    disposed = true;
    cancel();
  });

  function start(replacement?: LoginChallenge) {
    if (job) return job;
    const controller = new AbortController();
    job = {
      started: performance.now(),
      controller,
      result: prepare(controller, replacement),
    };
    return job;
  }

  function warm() {
    // A failed prefetch can be retried on submit, never on every keystroke.
    if (warmed || disposed) return;
    warmed = true;
    const current = start();
    void current.result.catch((error) => {
      // Once submitted, signIn owns cleanup and error reporting.
      if (!warmed || job !== current) return;
      job = undefined;
      if (
        error instanceof ApiError &&
        error.status === 429 &&
        error.retryAfter
      ) {
        backoff = { until: performance.now() + error.retryAfter * 1000, error };
      }
    });
  }

  async function signIn(credentials: Credentials & { rememberMe?: boolean }) {
    if (backoff) {
      const remaining = Math.ceil((backoff.until - performance.now()) / 1000);
      const { error } = backoff;
      if (remaining > 0) {
        throw new ApiError(
          429,
          error.message,
          error.code,
          error.requestId,
          remaining,
        );
      }
      backoff = undefined;
    }
    warmed = false;
    // Only explicit pre-authentication responses may cause a second submission.
    let refreshed = false;
    let upgraded = false;
    let replacement: LoginChallenge | undefined;
    while (true) {
      if (disposed) throw failed();
      const current = start(replacement);
      replacement = undefined;
      try {
        const proof = await current.result;
        if (job !== current) throw failed();
        if (!refreshed && performance.now() - current.started >= lifetimeMs) {
          refreshed = true;
          upgraded = false;
          continue;
        }
        try {
          return await withSessionCookie(() =>
            login(
              { body: { ...credentials, proof } },
              current.controller.signal,
            ),
          );
        } catch (error) {
          if (job !== current || !(error instanceof ApiError)) throw error;
          if (
            !refreshed &&
            error.status === 410 &&
            error.code === "pow_expired"
          ) {
            refreshed = true;
            // A fresh challenge starts at the default difficulty again.
            upgraded = false;
            continue;
          }
          if (
            !upgraded &&
            error.status === 409 &&
            error.code === "pow_upgrade" &&
            error.challenge &&
            error.challenge.limit > proof.challenge.limit
          ) {
            upgraded = true;
            replacement = error.challenge;
            continue;
          }
          throw error;
        }
      } finally {
        if (job === current) {
          job = undefined;
          warmed = false;
        }
      }
    }
  }
  return { warm, cancel, signIn };
}
