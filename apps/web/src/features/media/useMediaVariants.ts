import { inject } from "vue";
import { ApiError, type Card } from "@yochacha/api-client";
import { readingImages } from "./readingImages";
import { playback, type ImageQuality } from "./variants";

export function useMediaVariants() {
  const pool = inject(readingImages, undefined);
  async function loadVariants(
    card: Card,
    quality: ImageQuality,
    signal: AbortSignal,
    refresh = false,
  ) {
    const delays = [500, 1500, 3000];
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      try {
        return await (pool?.value?.variants.load(
          card,
          quality,
          signal,
          refresh,
        ) ?? playback(card, signal, quality));
      } catch (error) {
        const permanent =
          error instanceof ApiError &&
          error.status < 500 &&
          ![408, 429].includes(error.status);
        if (signal.aborted || permanent || attempt >= delays.length)
          throw error;
        await new Promise<void>((resolve) => {
          const finish = () => {
            clearTimeout(timer);
            signal.removeEventListener("abort", finish);
            resolve();
          };
          const timer = setTimeout(finish, delays[attempt]);
          signal.addEventListener("abort", finish, { once: true });
        });
      }
    }
  }
  return {
    loadVariants,
    hasImage: (key: string) => pool?.value?.hasImage(key),
    forget: (card: Card) => pool?.value?.variants.forget(card),
  };
}
