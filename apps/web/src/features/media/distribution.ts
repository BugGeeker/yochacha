import { ref } from "vue";
import type { Status } from "@yochacha/api-client";

export interface ProbeResult {
  status: "pass" | "warning" | "fail";
  message: string;
  label?: string;
  http?: number;
  hint?: string;
}

const prefix = ref("");
export const distributionNotice = ref("");
if (typeof navigator !== "undefined")
  navigator.serviceWorker?.addEventListener("message", (e) => {
    if (
      e.source === navigator.serviceWorker.controller &&
      e.data === "media-fallback" &&
      prefix.value
    )
      distributionNotice.value =
        "加速线路暂时不可用，受影响的分片已切换到主站直连。";
  });
export const distributed = (path: string) => prefix.value + path;
export function workerIssue() {
  if (!window.isSecureContext)
    return "当前连接无法启动 CDN 解密。局域网访问请使用受信任的 HTTPS，本机调试可用 http://127.0.0.1。";
  if (
    !navigator.serviceWorker ||
    !AbortSignal.any ||
    !AbortSignal.timeout ||
    typeof WebAssembly === "undefined"
  )
    return "请使用 HTTPS 和支持 Service Worker、WebAssembly 与请求取消的浏览器";
  return "";
}
let activeRevision = "";
export async function worker(revision = activeRevision, signal?: AbortSignal) {
  const issue = workerIssue();
  if (issue) throw Error(issue);
  const sw = navigator.serviceWorker;
  const script = new URL("/media-worker.js", location.origin);
  // 探测结果协议变化时，等待新 Worker 接管，即使 CDN 配置没有变动。
  script.searchParams.set("protocol", "2");
  if (revision) script.searchParams.set("v", revision);
  await sw.register(script.href, { updateViaCache: "none" });
  await sw.ready;
  signal?.throwIfAborted();
  return new Promise<ServiceWorker>((resolve, reject) => {
    function cleanup() {
      sw.removeEventListener("controllerchange", check);
      signal?.removeEventListener("abort", abort);
    }
    function abort() {
      cleanup();
      reject(signal?.reason);
    }
    function check() {
      if (sw.controller?.scriptURL === script.href) {
        cleanup();
        resolve(sw.controller);
      }
    }
    sw.addEventListener("controllerchange", check);
    signal?.addEventListener("abort", abort);
    check();
  });
}
export async function readyWorker(revision = activeRevision) {
  const controller = new AbortController();
  let timer: number | undefined;
  try {
    return await Promise.race([
      worker(revision, controller.signal),
      new Promise<never>((_, reject) => {
        timer = window.setTimeout(
          () => reject(Error("媒体服务启动超时，请刷新页面")),
          12000,
        );
      }),
    ]);
  } finally {
    controller.abort();
    clearTimeout(timer);
  }
}
export async function prepare(status: Status) {
  activeRevision = status.cdnRevision ?? "";
  if (status.user?.step !== "ready" || status.cdn == null) {
    distributionNotice.value = "";
    return "";
  }
  try {
    await readyWorker();
    distributionNotice.value = "";
    return "/_media/" + status.user.id;
  } catch {
    // 媒体不可用时仍允许管理员进入设置并停用 CDN。
    distributionNotice.value = status.cdn
      ? "浏览器无法启动媒体解密服务，已按管理员设置使用主站直连。"
      : "浏览器无法启动媒体解密服务，已禁止直连。请检查 HTTPS 并更新浏览器。";
    if (status.cdn) return "";
    return "/_media/unavailable";
  }
}
export function useDistribution(next: string) {
  if (prefix.value !== next) {
    clearStreams();
    prefix.value = next;
  }
}
export function clearStreams() {
  navigator.serviceWorker?.controller?.postMessage("clear");
}

// 部分浏览器会绕过 Service Worker 处理 download 属性。使用一次性同源导航流式保存。
export async function downloadFile(url: string, name: string) {
  if (!url.startsWith("/_media/")) {
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    return;
  }
  const worker = await readyWorker();
  const channel = new MessageChannel();
  const path = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("下载启动超时")), 5000);
    channel.port1.onmessage = (e) => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(e.data);
    };
    worker.postMessage({ download: url, name }, [channel.port2]);
  });
  if (!path.startsWith("/_media/save/")) throw Error();
  const frame = document.createElement("iframe");
  frame.hidden = true;
  frame.src = path;
  document.body.append(frame);
  setTimeout(() => frame.remove(), 60000);
}
