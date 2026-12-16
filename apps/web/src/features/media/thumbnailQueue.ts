import { thumbnailBatchUrl } from "@yochacha/api-client";

export interface ThumbnailGroup {
  versions: string;
  index: number;
}

interface Task {
  controller: AbortController;
  users: number;
  ready: Promise<Blob[]>;
}

// Keep two HTTP/1 slots available for pagination and foreground actions.
// One consumer leaving must not cancel the other tiles in the same group.
export class ThumbnailQueue {
  private readonly tasks = new Map<string, Task>();
  private readonly pending = new Set<() => void>();
  private running = 0;

  constructor(
    private readonly request: (
      url: string,
      controller: AbortController,
      init: RequestInit,
      read: (response: Response) => Promise<ArrayBuffer>,
    ) => Promise<ArrayBuffer>,
  ) {}

  // Batch failures and decode retries must share the same slots. Otherwise
  // four failed groups can immediately fan out into sixteen single downloads.
  schedule<T>(signal: AbortSignal, load: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      signal.throwIfAborted();
      const cancel = () => {
        this.pending.delete(start);
        reject(signal.reason);
      };
      const start = () => {
        signal.removeEventListener("abort", cancel);
        this.pending.delete(start);
        this.running++;
        const finish = () => {
          this.running--;
          this.pending.values().next().value?.();
        };
        try {
          void load().then(resolve, reject).then(finish);
        } catch (error) {
          finish();
          reject(error);
        }
      };
      if (this.running < 4) start();
      else {
        this.pending.add(start);
        signal.addEventListener("abort", cancel, { once: true });
      }
    });
  }

  private async load(versions: string, controller: AbortController) {
    const url = thumbnailBatchUrl({ query: { versions } });
    const bytes = await this.request(
      url,
      controller,
      {
        mode: "same-origin",
        redirect: "error",
      },
      async (response) => {
        if (
          response.headers.get("content-type") !== "application/octet-stream" ||
          Number(response.headers.get("content-length")) > 4 * (131072 + 4)
        ) {
          void response.body?.cancel().catch(() => {});
          throw new Error("Thumbnail batch unavailable");
        }
        return response.arrayBuffer();
      },
    );
    const view = new DataView(bytes);
    const frames: Blob[] = [];
    let offset = 0;
    for (const _id of versions.split(",")) {
      const size = view.getUint32(offset);
      offset += 4;
      if (!size || size > 131072 || offset + size > view.byteLength)
        throw new Error("Invalid thumbnail length");
      frames.push(
        new Blob([new Uint8Array(view.buffer, offset, size)], {
          type: "image/webp",
        }),
      );
      offset += size;
    }
    if (offset !== view.byteLength)
      throw new Error("Unexpected thumbnail data");
    return frames;
  }

  async get({ versions, index }: ThumbnailGroup, signal: AbortSignal) {
    signal.throwIfAborted();
    let task = this.tasks.get(versions);
    if (!task) {
      const controller = new AbortController();
      const ready = this.schedule(controller.signal, () =>
        this.load(versions, controller),
      );
      const current: Task = { controller, users: 0, ready };
      task = current;
      this.tasks.set(versions, current);
      const finish = () => {
        if (this.tasks.get(versions) === current) this.tasks.delete(versions);
      };
      void ready.then(finish, finish);
    }
    const group = task;
    group.users++;
    const leave = () => {
      if (--group.users === 0) {
        if (this.tasks.get(versions) === group) this.tasks.delete(versions);
        group.controller.abort();
      }
    };
    signal.addEventListener("abort", leave, { once: true });
    try {
      const frames = await group.ready;
      signal.throwIfAborted();
      return frames[index]!;
    } finally {
      signal.removeEventListener("abort", leave);
    }
  }
}
