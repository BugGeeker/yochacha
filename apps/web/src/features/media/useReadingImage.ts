import { inject, ref, watch } from "vue";
import type { ThumbnailGroup } from "./thumbnailQueue";
import { readingImages } from "./readingImages";

export function useReadingImage(
  source: () => string,
  directMode: () => boolean | undefined = () => false,
  onError?: () => void,
  retries = 3,
  group?: () => ThumbnailGroup | undefined,
) {
  const pool = inject(readingImages, undefined);
  const url = ref("");
  const blob = ref<Blob>();
  let discard: (() => void) | undefined;

  const revision = ref(0);
  let failures = 0;
  let timer: number | undefined;
  function cancel() {
    window.clearTimeout(timer);
    timer = undefined;
  }
  watch(source, () => {
    failures = 0;
    cancel();
  });
  function failed() {
    if (timer !== undefined) return;
    discard?.();
    url.value = "";
    if (failures >= retries) {
      onError?.();
      return;
    }
    timer = window.setTimeout(() => {
      timer = undefined;
      revision.value++;
    }, [500, 1500, 3000][failures++]);
  }
  watch(
    [source, directMode, () => pool?.value, revision],
    ([src, direct, cache], _, cleanup) => {
      discard = undefined;
      cleanup(cancel);
      blob.value = undefined;
      if (!src || !cache || direct || src.includes("?grant=")) {
        url.value = src;
        return;
      }
      url.value = "";
      const lease = cache.acquire(src, "auto", failures > 0, group?.());
      let active = true;
      discard = () => lease.release(true);
      cleanup(() => {
        active = false;
        lease.release();
      });
      void Promise.all([lease.ready, lease.blob])
        .then(([value, data]) => {
          if (!active) return;
          if (!value) return failed();
          blob.value = data;
          url.value = value;
        })
        .catch(() => {
          if (active) failed();
        });
    },
    { immediate: true },
  );
  return { url, failed, blob };
}
