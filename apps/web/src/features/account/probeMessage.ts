import { translate as t } from "../../locale";

// Keep the service worker protocol stable for tabs running an older worker.
// Display only the fixed diagnostic labels and the HTTP status.
export function probeMessage(result: string) {
  const http = /^(.+?) · (.+?)(?:请求)? HTTP (\d{3})$/.exec(result);
  if (http) return t(http[1]) + " · " + t(http[2]) + " HTTP " + http[3];
  const warning =
    /^无法确认 · (.+?)(请求，请检查错误响应 CORS|，请从受信网络核对防火墙和响应码)$/.exec(
      result,
    );
  if (warning)
    return (
      t("无法确认") +
      " · " +
      t(warning[1]) +
      " · " +
      (warning[2]!.startsWith("请求")
        ? t("请检查错误响应的 CORS 设置")
        : t("请从受信网络核对防火墙和响应码"))
    );
  return t(result);
}
