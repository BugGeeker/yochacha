import type { components } from "../generated/schema";
type LoginChallenge = components["schemas"]["LoginChallenge"];

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
    readonly requestId?: string,
    readonly retryAfter?: number,
    readonly challenge?: LoginChallenge,
  ) {
    super(message);
  }
}

function replacement(value: unknown): LoginChallenge | undefined {
  if (!value || typeof value !== "object") return;
  const { salt, target, limit, tick, expires, signature } =
    value as Partial<LoginChallenge>;
  if (
    typeof salt === "string" &&
    typeof target === "string" &&
    typeof limit === "number" &&
    typeof tick === "number" &&
    typeof expires === "number" &&
    typeof signature === "string"
  )
    return { salt, target, limit, tick, expires, signature };
}

let expired: (() => void) | undefined;
export function onExpired(handler: () => void) {
  expired = handler;
  return () => {
    if (expired === handler) expired = undefined;
  };
}

export function url(
  path: string,
  query?: Record<string, string | number | boolean | null | undefined>,
) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== null) params.set(key, String(value));
  }
  return params.size ? path + "?" + params : path;
}

function requestFailure(headers: Record<string, string> | undefined) {
  const tag = (
    new Headers(headers).get("accept-language") ??
    (typeof document === "undefined" ? "" : document.documentElement.lang)
  )
    .split(/[,;]/, 1)[0]!
    .trim()
    .toLowerCase();
  switch (tag.split("-")[0]) {
    case "zh":
      return /-(tw|hant|hk|mo)\b/.test(tag) ? "請求未完成" : "请求未完成";
    case "ko":
      return "요청을 완료하지 못했습니다.";
    case "ja":
      return "リクエストが完了しませんでした。";
    default:
      return "The request could not be completed.";
  }
}

export async function request<T>(
  method: string,
  path: string,
  body: unknown,
  signal?: AbortSignal,
  headers?: Record<string, string>,
): Promise<T> {
  const binary = body instanceof Blob;
  const response = await fetch(path, {
    method,
    cache: "no-store",
    credentials: "same-origin",
    mode: "same-origin",
    redirect: "error",
    signal,
    headers: {
      ...(typeof document !== "undefined" && document.documentElement.lang
        ? { "accept-language": document.documentElement.lang }
        : {}),
      ...headers,
      "x-yochacha": "1",
      "content-type": binary ? "application/octet-stream" : "application/json",
    },
    body: binary ? body : JSON.stringify(body),
  });
  if (!response.ok) {
    if (response.status === 401 && path !== "/api/sessions") expired?.();
    const reason: unknown = await response.json().catch(() => null);
    const field = (key: string) => {
      const value: unknown =
        reason && typeof reason === "object"
          ? Reflect.get(reason, key)
          : undefined;
      return typeof value === "string" ? value : undefined;
    };
    const retry = Number(response.headers.get("retry-after"));
    const code = field("code");
    throw new ApiError(
      response.status,
      field("message")?.trim() || requestFailure(headers),
      code,
      field("requestId"),
      response.status === 429 && Number.isSafeInteger(retry) && retry > 0
        ? retry
        : undefined,
      path === "/api/sessions" &&
        response.status === 409 &&
        code === "pow_upgrade"
        ? replacement(Reflect.get(reason as object, "challenge"))
        : undefined,
    );
  }
  return response.json();
}
