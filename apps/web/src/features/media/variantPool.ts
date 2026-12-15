import type { Card, Variant } from "@yochacha/api-client";
import { playback } from "./variants";

interface Pending {
  controller: AbortController;
  users: number;
  ready: Promise<Variant[]>;
}
type Entry = Variant[] | Pending;

// 生命周期只覆盖当前阅读页。卡片替换时结果随旧对象回收。
export class VariantPool {
  private entries = new WeakMap<Card, Entry>();
  private active = new Set<Pending>();
  async load(card: Card, signal: AbortSignal, refresh = false) {
    signal.throwIfAborted();
    if (card.grant) return playback(card, signal);
    let entry = this.entries.get(card);
    if (Array.isArray(entry)) {
      if (!refresh) return entry;
      entry = undefined;
    }
    if (!entry) {
      const controller = new AbortController();
      const pending: Pending = {
        controller,
        users: 0,
        ready: playback(card, controller.signal),
      };
      this.entries.set(card, pending);
      entry = pending;
      this.active.add(entry);
      const settle = (result?: Variant[]) => {
        this.active.delete(pending);
        if (this.entries.get(card) !== pending) return;
        if (result?.length && !controller.signal.aborted)
          this.entries.set(card, result);
        else this.entries.delete(card);
      };
      void pending.ready.then(settle, () => settle());
    }
    const job = entry;
    job.users++;
    const release = () => {
      if (--job.users === 0 && this.active.has(job)) {
        if (this.entries.get(card) === job) this.entries.delete(card);
        job.controller.abort();
      }
    };
    signal.addEventListener("abort", release, { once: true });
    try {
      const result = await job.ready;
      signal.throwIfAborted();
      job.controller.signal.throwIfAborted();
      return result;
    } finally {
      if (!signal.aborted) {
        signal.removeEventListener("abort", release);
        release();
      }
    }
  }
  forget(card: Card) {
    this.entries.delete(card);
  }
  clear() {
    this.entries = new WeakMap();
    for (const job of this.active) job.controller.abort();
    this.active.clear();
  }
}
