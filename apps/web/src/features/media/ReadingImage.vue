<script setup lang="ts">
import { useReadingImage } from "./useReadingImage";
const props = defineProps<{
  src: string;
  retries?: number;
  direct?: boolean;
}>();
const emit = defineEmits<{ error: [] }>();
const { url, failed } = useReadingImage(
  () => props.src,
  () => props.direct,
  () => emit("error"),
  props.retries,
);
</script>
<template>
  <img v-if="url" :src="url" decoding="async" @error="failed" />
</template>
