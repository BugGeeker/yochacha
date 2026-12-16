<script setup lang="ts">
import { watch, ref } from "vue";
import { animated, vToneImage } from "./toneImage";
import type { SkinTone } from "../../skinTone";
import type { ThumbnailGroup } from "./thumbnailQueue";
import { useReadingImage } from "./useReadingImage";
const props = defineProps<{
  src: string;
  retries?: number;
  direct?: boolean;
  group?: ThumbnailGroup;
  tone?: SkinTone;
  waitForDecode?: boolean;
  // Direct streams have no cached bytes to inspect for an animation header.
  originalFormat?: string | null;
}>();
const emit = defineEmits<{ error: []; decoded: [] }>();
const { url, failed, blob } = useReadingImage(
  () => props.src,
  () => props.direct,
  () => emit("error"),
  props.retries,
  () => props.group,
);
// Let native load listeners account for the image immediately, even if
// decoding spans a scroll. Only retire the preview once pixels are ready.
async function decode(event: Event) {
  if (!props.waitForDecode) return;
  const img = event.target as HTMLImageElement;
  const source = url.value;
  const current = () => img.isConnected && source === url.value;
  try {
    await img.decode();
  } catch {
    // A source change or unmount can also interrupt decoding.
    if (current()) failed();
    return;
  }
  if (current()) emit("decoded");
}
const staticImage = ref(false);
watch(
  [
    blob,
    () => !!props.tone && props.tone !== "off",
    () => props.originalFormat,
  ],
  ([data, enabled, format], _, cleanup) => {
    staticImage.value =
      enabled && !data && !/[./](gif|webp|a?png|avif)$/i.test(format ?? "");
    if (!enabled || !data) return;
    let active = true;
    cleanup(() => {
      active = false;
    });
    void animated(data).then(
      (moving) => {
        if (active) staticImage.value = !moving;
      },
      () => {},
    );
  },
  { immediate: true, flush: "sync" },
);
</script>
<template>
  <img
    v-if="url"
    v-tone-image="staticImage ? tone : undefined"
    :src="url"
    decoding="async"
    @load="decode"
    @error="failed"
  />
</template>
