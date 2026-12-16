import type { InjectionKey, ShallowRef } from "vue";
import { ThumbnailQueue, type ThumbnailGroup } from "./thumbnailQueue";
import { VariantPool } from "./variantPool";

interface Entry {
  users: number;
  controller: AbortController;
  pending: Promise<Blob>;
  bytes: number;
  url?: string;
}

// A stalled fetch never reaches the component's error/retry handler. Limit
// inactivity, not total download time. CDN segments have their own timeouts.
async function fetchImage<T>(
  key: string,
  controller: AbortController,
  init: RequestInit,
  read: (response: Response) => Promise<T>,
) {
  const { signal } = controller;
  const cdn = key.startsWith("/_media/");
  let timer: ReturnType<typeof setTimeout> | undefined;
  function progress() {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), 15000);
  }
  if (!cdn) progress();
  try {
    const response = await fetch(key, { ...init, signal });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw Error("图片暂不可用");
    }
    if (
      signal.aborted ||
      cdn ||
      !response.body ||
      typeof TransformStream === "undefined"
    )
      return await read(response);
    progress();
    const stream = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, output) {
          progress();
          output.enqueue(chunk);
        },
      }),
      { signal },
    );
    return await read(new Response(stream, { headers: response.headers }));
  } finally {
    clearTimeout(timer);
  }
}

// 一次阅读独占。最后一个节点卸载后释放图片 URL，只保留限量的编码数据。
export class ReadingImages {
  private entries = new Map<string, Entry>();
  private readonly thumbnails = new ThumbnailQueue(fetchImage);
  private retained = 0;
  readonly variants = new VariantPool();
  constructor(
    private readonly budget = 8 * 1024 * 1024,
    private readonly limit = 48,
  ) {}

  private remove(key: string, entry: Entry) {
    if (this.entries.get(key) !== entry) return;
    this.entries.delete(key);
    entry.controller.abort();
    if (entry.url) URL.revokeObjectURL(entry.url);
    if (!entry.users) this.retained -= entry.bytes;
  }

  private trim() {
    let unused = 0;
    for (const e of this.entries.values()) if (!e.users) unused++;
    for (const [key, e] of this.entries) {
      if (this.retained <= this.budget && unused <= this.limit) break;
      if (!e.users) {
        this.remove(key, e);
        unused--;
      }
    }
  }

  hasImage(key: string) {
    return !!this.entries.get(key)?.bytes;
  }

  preload(keys: string[]) {
    for (const [index, key] of keys.entries()) {
      if (this.entries.has(key)) continue;
      const lease = this.acquire(key, index === 0 ? "high" : "low");
      // A mounted image acquires the same request. Failed speculative
      // downloads leave no broken cache entry or visible retry control.
      void lease.ready.then(
        () => lease.release(),
        () => lease.release(true),
      );
    }
  }

  acquire(
    key: string,
    priority: RequestPriority = "auto",
    reload = false,
    group?: ThumbnailGroup,
  ) {
    let entry = this.entries.get(key);
    if (entry) {
      if (!entry.users) this.retained -= entry.bytes;
      this.entries.delete(key);
    } else {
      const controller = new AbortController();
      const single = () =>
        fetchImage(
          key,
          controller,
          { priority, cache: reload ? "reload" : "default" },
          async (response) => {
            if (!response.headers.get("content-type")?.startsWith("image/")) {
              void response.body?.cancel().catch(() => {});
              throw Error("图片暂不可用");
            }
            return response.blob();
          },
        );
      const fallback = () =>
        this.thumbnails.schedule(controller.signal, single);
      const pending = !group
        ? single()
        : reload
          ? fallback()
          : this.thumbnails.get(group, controller.signal).catch(fallback);
      entry = { users: 0, controller, pending, bytes: 0 };
    }
    this.entries.set(key, entry);
    const current = entry;
    current.users++;
    let released = false;
    return {
      blob: current.pending,
      ready: current.pending.then((blob) => {
        if (released || current.controller.signal.aborted) return;
        current.bytes = blob.size;
        return (current.url ??= URL.createObjectURL(blob));
      }),
      release: (failed = false) => {
        if (released) return;
        released = true;
        if (this.entries.get(key) !== current) return;
        if (failed) current.bytes = 0;
        if (--current.users) return;
        if (current.url) URL.revokeObjectURL(current.url);
        current.url = undefined;
        this.retained += current.bytes;
        if (!current.bytes || current.bytes > this.budget)
          this.remove(key, current);
        else this.trim();
      },
    };
  }

  clear() {
    this.variants.clear();
    for (const [key, entry] of this.entries) this.remove(key, entry);
  }
}
export const readingImages: InjectionKey<
  ShallowRef<ReadingImages | undefined>
> = Symbol("readingImages");
