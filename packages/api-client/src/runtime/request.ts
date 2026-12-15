export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
    readonly requestId?: string,
  ) {
    super(message);
  }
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
    if (
      response.status === 401 &&
      path !== "/api/sessions" &&
      path !== "/api/vault/unlock"
    )
      expired?.();
    const reason: unknown = await response.json().catch(() => null);
    const field = (key: string) => {
      const value: unknown =
        reason && typeof reason === "object"
          ? Reflect.get(reason, key)
          : undefined;
      return typeof value === "string" ? value : undefined;
    };
    throw new ApiError(
      response.status,
      field("message")?.trim() || requestFailure(headers),
      field("code"),
      field("requestId"),
    );
  }
  return response.json();
}
