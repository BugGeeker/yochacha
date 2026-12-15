<script setup lang="ts">
import { watch, ref } from "vue";
import { animated, vToneImage } from "./toneImage";
import type { SkinTone } from "../../skinTone";
import { useReadingImage } from "./useReadingImage";
const props = defineProps<{
  src: string;
  retries?: number;
  direct?: boolean;
  tone?: SkinTone;
  // Direct streams have no cached bytes to inspect for an animation header.
  originalFormat?: string | null;
}>();
const emit = defineEmits<{ error: [] }>();
const { url, failed, blob } = useReadingImage(
  () => props.src,
  () => props.direct,
  () => emit("error"),
  props.retries,
);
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
    @error="failed"
  />
</template>
