<script setup lang="ts">
import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
  nextTick,
} from "vue";
import {
  readPdfPosition,
  savePdfPosition,
  type Card,
  type PdfPosition,
  ApiError,
} from "@yochacha/api-client";
import { Download, X } from "@yochacha/ui";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { openPdf } from "../../shared/pdf";
import { originalUrl } from "../media/variants";
import PdfPage from "./PdfPage.vue";
import PdfDock from "./PdfDock.vue";
import { usePdfLayout } from "./pdfLayout";
const props = defineProps<{ user: string; card: Card; version: string }>();
const emit = defineEmits<{ close: []; download: [] }>();
const address = {
  id: props.card.id,
  query: { grant: props.card.grant ?? undefined },
};
const key = "pdf-mode/" + props.user + "/" + props.card.id;
const pendingKey = key + "/pending/" + (props.card.grant ?? "owner");
const explicit = Number(new URL(location.href).searchParams.get("pdfPage"));
const { mode, cover, zoom } = usePdfLayout(props.user, props.card.id);
const rtl = ref(false);
const panel = ref<"thumbs" | "settings" | null>(null);
const doc = shallowRef<PDFDocumentProxy>(),
  stage = ref<HTMLElement>(),
  root = ref<HTMLElement>();
const page = ref(1),
  fraction = ref(0),
  visible = ref(true),
  failed = ref(false),
  warning = ref("");
const width = ref(innerWidth),
  height = ref(innerHeight);
const total = computed(() => doc.value?.numPages ?? 1);
const scroll = computed(() => mode.value === "scroll" && total.value > 1);
const pair = computed(() => mode.value === "double" && total.value > 1);
const ratios = ref(new Map<number, number>());
const spread = computed(() => {
  const n = page.value;
  if (!pair.value || (cover.value && n === 1)) return [n];
  const start = n - ((n - 1 - Number(cover.value)) % 2);
  // Keep the next pair aligned if a full-width illustration splits this pair.
  if (
    start >= total.value ||
    (ratios.value.get(start) ?? 1) < 1 ||
    (ratios.value.get(start + 1) ?? 1) < 1
  )
    return [n];
  return [start, start + 1];
});
const first = computed(() => spread.value[0]!);
const paper = computed(() => Math.min(width.value, 1120) * zoom.value);
const offsets = computed(() => {
  const result = [0];
  if (scroll.value)
    for (let n = 1; n <= total.value; n++)
      result.push(
        result[n - 1]! +
          Math.ceil(paper.value * (ratios.value.get(n) ?? 1.414)) +
          6,
      );
  return result;
});
// Browsers cap element height. Keep scroll coordinates local to a sliding
// window while page offsets and saved progress stay document-relative.
const maxHeight = 8_000_000;
const origin = ref(0);
const fullHeight = computed(() =>
  scroll.value
    ? offsets.value[total.value]! +
      Math.max(0, height.value - pageHeight(total.value))
    : 0,
);
function rebase(top: number) {
  const end = Math.max(0, fullHeight.value - maxHeight);
  const local = top - origin.value;
  if (origin.value > end || local < maxHeight / 4 || local > maxHeight * 0.75)
    origin.value = Math.max(0, Math.min(end, Math.round(top - maxHeight / 2)));
}
const windowPages = computed(() =>
  Array.from({ length: 7 }, (_, i) => page.value + i - 2).filter(
    (n) => n >= 1 && n <= total.value,
  ),
);
function measure(n: number, ratio: number) {
  if (ratios.value.get(n) === ratio) return;
  ratios.value.set(n, ratio);
  if (scroll.value) align();
}
function align() {
  const top = scroll.value
    ? offsets.value[page.value - 1]! + fraction.value * pageHeight(page.value)
    : 0;
  rebase(top);
  nextTick(() => {
    const el = stage.value;
    if (el) el.scrollTop = top - origin.value;
  });
}
function pageHeight(n: number) {
  return offsets.value[n]! - offsets.value[n - 1]! - 6;
}
function scrolled() {
  if (!scroll.value || !stage.value || !doc.value) return;
  const local = stage.value.scrollTop;
  const top = local + origin.value;
  rebase(top);
  if (local !== top - origin.value) stage.value.scrollTop = top - origin.value;
  let l = 1,
    r = total.value;
  while (l < r) {
    const mid = (l + r) >> 1;
    if (offsets.value[mid]! <= top + 0.75) l = mid + 1;
    else r = mid;
  }
  page.value = l;
  fraction.value = Math.max(
    0,
    Math.min(1, (top - offsets.value[l - 1]!) / pageHeight(l)),
  );
}
function jump(n: number) {
  if (!Number.isFinite(n)) return;
  page.value = Math.max(1, Math.min(total.value, Math.round(n)));
  fraction.value = 0;
  align();
}
function turn(step: number) {
  const n = step > 0 ? first.value + spread.value.length : first.value - 1;
  if (n >= 1 && n <= total.value) jump(n);
}
function arrow(right: boolean) {
  turn(right !== (rtl.value && !scroll.value) ? 1 : -1);
}
function toggleTools() {
  if (panel.value) panel.value = null;
  else visible.value = !visible.value;
  root.value?.focus({ preventScroll: true });
}
function keyboard(e: KeyboardEvent) {
  if (e.key === "Escape" && panel.value) {
    e.preventDefault();
    toggleTools();
    return;
  }
  if (
    e.target instanceof HTMLInputElement ||
    e.target instanceof HTMLSelectElement
  )
    return;
  if (e.key === "ArrowLeft" || e.key === "ArrowRight")
    arrow(e.key === "ArrowRight");
  else if (e.key === "Home") jump(1);
  else if (e.key === "End") jump(total.value);
  else if (e.key === "PageDown" || e.key === "PageUp")
    turn(e.key === "PageDown" ? 1 : -1);
  else if (e.key === " " && !(e.target instanceof HTMLButtonElement))
    toggleTools();
  else return;
  e.preventDefault();
}
let touch: Touch | undefined;
function swipe(e: TouchEvent) {
  const end = e.changedTouches[0];
  if (
    touch &&
    end &&
    !scroll.value &&
    zoom.value === 1 &&
    Math.abs(touch.clientY - end.clientY) < 50 &&
    Math.abs(touch.clientX - end.clientX) > 55
  )
    arrow(touch.clientX > end.clientX);
  touch = undefined;
}
// Keep the last unacknowledged write, scoped to the reader and grant.
// Resume it only when the server still has its base revision.
function pending() {
  try {
    const old = JSON.parse(
      localStorage.getItem(pendingKey) ?? "null",
    ) as PdfPosition | null;
    if (
      old?.version === props.version &&
      old.page >= 1 &&
      old.page <= total.value &&
      Number.isInteger(old.page) &&
      old.fraction >= 0 &&
      old.fraction <= 1 &&
      typeof old.rtl === "boolean"
    )
      return old;
  } catch {}
}
function remember(body: PdfPosition) {
  try {
    localStorage.setItem(pendingKey, JSON.stringify(body));
  } catch {}
}
function forget(body: PdfPosition) {
  try {
    // A second tab may already have queued another position.
    if (localStorage.getItem(pendingKey) === JSON.stringify(body))
      localStorage.removeItem(pendingKey);
  } catch {}
}
let position: PdfPosition | undefined,
  timer = 0,
  saving = false,
  dead = false,
  dirty = false;
function snapshot(base: PdfPosition): PdfPosition {
  return {
    ...base,
    page: page.value,
    fraction: fraction.value,
    rtl: rtl.value,
  };
}
function checkpoint() {
  if (dirty && position && saving) remember(snapshot(position));
  void flush();
}
function visibilityChanged() {
  if (document.hidden) checkpoint();
}
async function flush() {
  if (!position || saving || !dirty) return;
  saving = true;
  dirty = false;
  const body = snapshot(position);
  // Navigation may terminate fetch before its rejection handler can run.
  remember(body);
  try {
    position = await savePdfPosition({ ...address, body });
    forget(body);
    warning.value = "";
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) {
      position = undefined;
      forget(body);
      warning.value = "阅读进度已在其他设备更新";
    } else {
      if (
        !(e instanceof ApiError) ||
        e.status >= 500 ||
        [408, 429].includes(e.status)
      ) {
        dirty = true;
      } else forget(body);
      warning.value = "进度未同步";
    }
  } finally {
    saving = false;
    if (dirty && !warning.value) void flush();
  }
}
watch(
  [page, fraction, rtl],
  () => {
    if (!position) return;
    dirty = true;
    clearTimeout(timer);
    timer = window.setTimeout(flush, 500);
  },
  { flush: "sync" },
);
watch([mode, cover, zoom, width, height], align);
let task: ReturnType<typeof openPdf> | undefined;
async function load() {
  failed.value = false;
  try {
    await task?.destroy();
    if (dead) return;
    task = openPdf(originalUrl(props.card, props.version));
    const [pdf, saved] = await Promise.all([
      task.promise,
      readPdfPosition(address).catch(() => undefined),
    ]);
    if (dead) return;
    doc.value = pdf;
    if (saved?.version === props.version) {
      const old = pending();
      const resume = old?.revision === saved.revision ? old : saved;
      if (old && resume === saved) forget(old);
      page.value = resume.page;
      fraction.value = resume.fraction;
      rtl.value = resume.rtl;
      position = saved;
      if (resume !== saved) {
        dirty = true;
        timer = window.setTimeout(flush, 500);
      }
    } else warning.value = "进度未同步";
    if (Number.isInteger(explicit) && explicit >= 1 && explicit <= pdf.numPages)
      jump(explicit);
    else align();
  } catch {
    failed.value = true;
  }
}
const resize = new ResizeObserver(([entry]) => {
  if (entry) {
    width.value = entry.contentRect.width;
    height.value = entry.contentRect.height;
  }
});
onMounted(() => {
  root.value?.focus();
  resize.observe(stage.value!);
  void load();
  window.addEventListener("pagehide", checkpoint);
  document.addEventListener("visibilitychange", visibilityChanged);
  window.addEventListener("online", flush);
});
onBeforeUnmount(() => {
  dead = true;
  resize.disconnect();
  window.removeEventListener("pagehide", checkpoint);
  document.removeEventListener("visibilitychange", visibilityChanged);
  window.removeEventListener("online", flush);
  clearTimeout(timer);
  checkpoint();
  void task?.destroy().catch(() => {});
});
</script>
<template>
  <section ref="root" class="pdf-reader" tabindex="-1" @keydown="keyboard">
    <div
      ref="stage"
      class="pdf-stage"
      :class="{ paged: !scroll && zoom === 1 }"
      @scroll.passive="scrolled"
      @click="toggleTools"
      @touchstart.passive="
        touch = $event.touches.length === 1 ? $event.touches[0] : undefined
      "
      @touchend.passive="swipe"
    >
      <template v-if="doc">
        <div
          v-if="scroll"
          class="roll"
          :style="{
            height: Math.min(fullHeight, maxHeight) + 'px',
            width: paper + 'px',
          }"
        >
          <PdfPage
            v-for="n in windowPages"
            :key="n"
            :doc="doc"
            :page="n"
            :width="paper"
            :height="pageHeight(n)"
            :style="{
              position: 'absolute',
              top: offsets[n - 1]! - origin + 'px',
            }"
            @measure="measure"
          />
        </div>
        <div
          v-else
          class="pages"
          :class="{ paired: spread.length === 2, rtl }"
          :style="{
            flexDirection: rtl ? 'row-reverse' : 'row',
            width: width * zoom + 'px',
          }"
        >
          <PdfPage
            v-for="n in spread"
            :key="n"
            :doc="doc"
            :page="n"
            :width="(width * zoom) / spread.length"
            :height="height * zoom"
            @measure="measure"
          />
        </div>
      </template>
      <div v-else class="loading">
        <button v-if="failed" @click.stop="load">{{ $t("重试") }}</button><span
          v-else
          >{{ $t("正在载入…") }}</span
        >
      </div>
    </div>
    <div v-show="visible || failed" class="tools">
      <div class="pdf-bar pdf-glass">
        <button :aria-label="$t('关闭预览')" @click="emit('close')">
          <X />
        </button>
        <span class="truncate" :title="card.title">{{ card.title }}</span>
        <button
          :aria-label="$t('下载 PDF')"
          :title="$t('下载 PDF')"
          @click="emit('download')"
        >
          <Download /><span>{{ $t("下载 PDF") }}</span>
        </button>
      </div>
      <PdfDock
        v-if="doc"
        v-model:panel="panel"
        v-model:mode="mode"
        v-model:cover="cover"
        v-model:rtl="rtl"
        v-model:zoom="zoom"
        :doc="doc"
        :page="page"
        :at-start="first === 1"
        :at-end="first + spread.length > total"
        :warning="warning"
        @jump="jump"
        @focus-reader="root?.focus({ preventScroll: true })"
        @turn="turn"
      />
    </div>
  </section>
</template>
<style scoped>
.pdf-reader,
.pdf-stage,
.tools,
.loading {
  position: absolute;
  inset: 0;
  outline: none;
}
.pdf-stage {
  overflow: auto;
  overscroll-behavior: contain;
  overflow-anchor: none;
  background: #0c0c0f;
}
.paged {
  touch-action: pan-y pinch-zoom;
}
.pages,
.pdf-bar {
  display: flex;
  align-items: center;
}
.paired:not(.rtl) :deep(.pdf-sheet:first-child canvas),
.paired.rtl :deep(.pdf-sheet:last-child canvas) {
  object-position: right center;
}
.paired:not(.rtl) :deep(.pdf-sheet:last-child canvas),
.paired.rtl :deep(.pdf-sheet:first-child canvas) {
  object-position: left center;
}
.roll {
  margin: auto;
  position: relative;
  overflow: clip;
}
.loading {
  display: grid;
  place-items: center;
}
.tools {
  pointer-events: none;
  font-size: 14px;
  font-variant-numeric: tabular-nums;
}
.tools :deep(.pdf-glass) {
  background: rgb(31 35 43 / 94%);
  border: 1px solid rgb(255 255 255 / 17%);
  box-shadow: 0 4px 16px rgb(5 10 22 / 14%);
}
@supports (
  (backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))
) {
  .tools :deep(.pdf-glass) {
    background: rgb(24 29 38 / 62%);
    -webkit-backdrop-filter: blur(22px) saturate(140%);
    backdrop-filter: blur(22px) saturate(140%);
  }
}
@media (prefers-reduced-transparency: reduce), (prefers-contrast: more) {
  .tools :deep(.pdf-glass) {
    background: #20232b;
  }
}
.tools .pdf-bar.pdf-glass {
  pointer-events: auto;
  position: absolute;
  inset: 0 0 auto;
  padding: calc(4px + env(safe-area-inset-top))
    max(10px, env(safe-area-inset-right)) 4px
    max(10px, env(safe-area-inset-left));
  gap: 6px;
  line-height: 20px;
  border-width: 0 0 1px;
  border-color: #ffffff1c;
  box-shadow: none;
}
.pdf-bar > span {
  flex: 1;
  min-width: 0;
  font-weight: 500;
}
button {
  border-radius: 22px;
  min-height: 44px;
  min-width: 44px;
  padding: 0 12px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
}
.pdf-bar svg {
  display: block;
  width: 20px;
  height: 20px;
}
button:hover {
  background: #ffffff16;
}
@media (max-width: 600px) {
  .pdf-bar button span {
    display: none;
  }
  .tools .pdf-bar.pdf-glass {
    padding-inline: max(4px, env(safe-area-inset-left))
      max(4px, env(safe-area-inset-right));
    gap: 2px;
  }
}
</style>
