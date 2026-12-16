<script setup lang="ts">
import { ref, watch, onMounted } from "vue";
import type { PDFDocumentProxy, RenderTask, PDFPageProxy } from "pdfjs-dist";
const props = defineProps<{
  doc: PDFDocumentProxy;
  page: number;
  width: number;
  height?: number;
  small?: boolean;
}>();
const emit = defineEmits<{ measure: [number, number] }>();
const surface = ref<HTMLCanvasElement>();
const failed = ref(false),
  ready = ref(false),
  retry = ref(0);
onMounted(() =>
  watch(
    () => [props.page, props.width, props.height, retry.value],
    async (_, __, cleanup) => {
      let task: RenderTask | undefined,
        proxy: PDFPageProxy | undefined,
        dead = false;
      const canvas = surface.value!;
      cleanup(() => {
        dead = true;
        task?.cancel();
        proxy?.cleanup();
        canvas.width = canvas.height = 0;
      });
      failed.value = ready.value = false;
      try {
        const page = await props.doc.getPage(props.page);
        if (dead) return;
        proxy = page;
        const view = page.getViewport({ scale: 1 });
        emit("measure", props.page, view.height / view.width);
        const scale = Math.min(
          props.width / view.width,
          (props.height ?? Infinity) / view.height,
        );
        const viewport = page.getViewport({
          scale: Math.min(
            scale * devicePixelRatio,
            Math.sqrt(
              (props.small ? 45000 : 4500000) / (view.height * view.width),
            ),
            8192 / Math.max(view.width, view.height),
          ),
        });
        canvas.width = Math.max(1, Math.round(viewport.width));
        canvas.height = Math.max(1, Math.round(viewport.height));
        task = page.render({ canvas, viewport });
        await task.promise;
        if (!dead) ready.value = true;
      } catch {
        if (!dead) failed.value = true;
      }
    },
    { immediate: true },
  ),
);
</script>
<template>
  <div
    class="pdf-sheet"
    :style="{ width: width + 'px', height: height ? height + 'px' : '100%' }"
  >
    <canvas
      ref="surface"
      :style="{ opacity: ready ? 1 : 0 }"
      :aria-label="String(page)"
    />
    <button v-if="failed && !small" @click.stop="retry++">
      {{ $t("重试") }}
    </button>
    <small v-else-if="!ready">{{ page }}</small>
  </div>
</template>
<style scoped>
.pdf-sheet {
  display: grid;
  place-items: center;
  flex: none;
  overflow: hidden;
  position: relative;
}
canvas {
  object-fit: contain;
  display: block;
  width: 100%;
  height: 100%;
  min-height: 0;
  min-width: 0;
  transition: opacity 0.12s;
}
.pdf-sheet > *:not(canvas) {
  position: absolute;
  color: #ccc;
}
</style>
