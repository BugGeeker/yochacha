<script lang="ts">
let queue = Promise.resolve();
</script>
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import type { Volume } from "./pdfDraft";
import type { PDFDocumentLoadingTask } from "pdfjs-dist";
const props = defineProps<{ item: Volume }>();
const surface = ref<HTMLCanvasElement>();
let task: PDFDocumentLoadingTask | undefined,
  disposed = false;
let cancel: (() => void) | undefined;
async function preview(item: Volume, file: File) {
  const { openPdf } = await import("../../shared/pdf");
  if (disposed) return;
  task = openPdf(file);
  const doc = await task.promise;
  if (disposed) return;
  item.problem = undefined;
  item.pages = doc.numPages;
  const info = (await doc.getMetadata()).info as { Author?: string };
  if (disposed) return;
  const candidate = info.Author?.trim();
  if (candidate && candidate.length <= 120 && !/[\p{Cc}]/u.test(candidate))
    item.suggestion = candidate;
  const page = await doc.getPage(1);
  if (disposed) return;
  const original = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({
    scale: 160 / Math.max(original.width, original.height),
  });
  const canvas = surface.value!;
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  await page.render({ canvas, viewport }).promise;
}
async function render() {
  const { item } = props;
  const file = item.entry.file;
  if (disposed || !(file instanceof File)) return;
  // Destroying a loading worker can leave its document promise pending.
  // Always release the next visible cover on cancellation or timeout.
  const cancelled = new Promise<void>((resolve) => {
    cancel = resolve;
  });
  const timeout = window.setTimeout(() => {
    disposed = true;
    item.problem = "无法预览";
    cancel?.();
  }, 25000);
  try {
    await Promise.race([preview(item, file), cancelled]);
  } catch (e) {
    if (!disposed)
      item.problem =
        e instanceof Error && e.name === "PasswordException"
          ? "需要打开口令"
          : "无法预览";
  } finally {
    clearTimeout(timeout);
    cancel = undefined;
    void task?.destroy().catch(() => {});
    task = undefined;
  }
}
const observer = new IntersectionObserver((entries) => {
  if (entries.some((e) => e.isIntersecting)) {
    observer.disconnect();
    queue = queue.then(render, render);
  }
});
onMounted(() => observer.observe(surface.value!));
onBeforeUnmount(() => {
  disposed = true;
  observer.disconnect();
  cancel?.();
});
</script>
<template><canvas ref="surface" aria-hidden="true" /></template>
<style scoped>
canvas {
  object-fit: contain;
  width: 46px;
  height: 60px;
  flex: none;
  background: #8881;
  border-radius: 4px;
}
</style>
