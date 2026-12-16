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
import { X, ChevronLeft, ChevronRight } from "@yochacha/ui";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { openPdf } from "../../shared/pdf";
import { originalUrl } from "../media/variants";
import PdfPage from "./PdfPage.vue";
const props = defineProps<{ user: string; card: Card; version: string }>();
const emit = defineEmits<{ close: []; download: [] }>();
const address = {
  id: props.card.id,
  query: { grant: props.card.grant ?? undefined },
};
const key = "pdf-mode/" + props.user + "/" + props.card.id;
const pendingKey = key + "/pending/" + (props.card.grant ?? "owner");
const explicit = Number(new URL(location.href).searchParams.get("pdfPage"));
const mode = ref("single"),
  cover = ref(true),
  rtl = ref(false),
  zoom = ref(1);
try {
  const pref = JSON.parse(localStorage.getItem(key) ?? "{}");
  if (["single", "double", "scroll"].includes(pref.mode))
    mode.value = pref.mode;
  cover.value = pref.cover !== false;
} catch {}
const doc = shallowRef<PDFDocumentProxy>(),
  stage = ref<HTMLElement>(),
  root = ref<HTMLElement>();
const page = ref(1),
  fraction = ref(0),
  visible = ref(true),
  strip = ref(false),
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
const thumbs = computed(() =>
  Array.from(
    { length: Math.min(7, total.value) },
    (_, i) => Math.max(1, Math.min(page.value - 3, total.value - 6)) + i,
  ),
);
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
  nextTick(() => {
    const el = stage.value;
    if (el)
      el.scrollTop = scroll.value
        ? offsets.value[page.value - 1]! +
          fraction.value * pageHeight(page.value)
        : 0;
  });
}
function pageHeight(n: number) {
  return offsets.value[n]! - offsets.value[n - 1]! - 6;
}
function scrolled() {
  if (!scroll.value || !stage.value || !doc.value) return;
  const top = stage.value.scrollTop;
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
  turn(right !== rtl.value ? 1 : -1);
}
function keyboard(e: KeyboardEvent) {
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
    visible.value = !visible.value;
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
watch([mode, cover, zoom, width, height], () => {
  try {
    localStorage.setItem(
      key,
      JSON.stringify({ mode: mode.value, cover: cover.value }),
    );
  } catch {}
  align();
});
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
      @click="visible = !visible"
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
            height:
              offsets[total]! + Math.max(0, height - pageHeight(total)) + 'px',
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
            :style="{ position: 'absolute', top: offsets[n - 1] + 'px' }"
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
      <div class="pdf-bar">
        <button :aria-label="$t('关闭预览')" @click="emit('close')">
          <X />
        </button>
        <span class="truncate">{{ card.title }}</span>
        <button @click="emit('download')">{{ $t("下载 PDF") }}</button>
      </div>
      <div v-if="doc" class="dock">
        <small v-if="warning" role="status">{{ $t(warning) }}</small>
        <div v-if="strip && total > 1" class="mini">
          <button
            v-for="n in thumbs"
            :key="n"
            :aria-pressed="page === n"
            @click="jump(n)"
          >
            <PdfPage :doc="doc" :page="n" :width="60" :height="74" small />{{
              n
            }}
          </button>
        </div>
        <div v-if="total > 1" class="navline">
          <button
            :aria-label="$t('上一页')"
            :disabled="first === 1"
            @click="turn(-1)"
          >
            <ChevronLeft />
          </button>
          <input
            type="range"
            :min="1"
            :max="total"
            :value="page"
            :aria-label="$t('页码')"
            @input="jump(Number(($event.target as HTMLInputElement).value))"
          />
          <input
            type="number"
            :aria-label="$t('跳转到页')"
            :min="1"
            :max="total"
            :value="page"
            @change="jump(Number(($event.target as HTMLInputElement).value))"
            @keydown.enter="($event.target as HTMLInputElement).blur()"
          />
          / {{ total }}
          <button
            :aria-label="$t('下一页')"
            :disabled="first + spread.length > total"
            @click="turn(1)"
          >
            <ChevronRight />
          </button>
        </div>
        <div class="settings">
          <template v-if="total > 1">
            <button :aria-pressed="strip" @click="strip = !strip">
              {{ $t("缩略图") }}
            </button>
            <select v-model="mode" :aria-label="$t('阅读模式')">
              <option value="single">{{ $t("单页") }}</option>
              <option value="double">{{ $t("双页") }}</option>
              <option value="scroll">{{ $t("连续滚动") }}</option>
            </select>
            <button v-if="!scroll" :aria-pressed="rtl" @click="rtl = !rtl">
              {{ $t(rtl ? "从右向左" : "从左向右") }}
            </button>
            <button v-if="pair" :aria-pressed="cover" @click="cover = !cover">
              {{ $t("封面独立") }}
            </button>
          </template>
          <select v-model.number="zoom" :aria-label="$t('缩放')">
            <option v-for="n in [1, 1.25, 1.5, 2, 3]" :key="n" :value="n">
              {{ n * 100 }}%
            </option>
          </select>
        </div>
      </div>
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
.pdf-bar,
.settings,
.mini,
.navline {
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
.pdf-bar,
.dock {
  pointer-events: auto;
  position: absolute;
  background: #1e1e24ed;
  backdrop-filter: blur(20px);
  box-shadow: 0 6px 30px #0003;
}
.pdf-bar {
  top: 0;
  width: 100%;
  padding: calc(7px + env(safe-area-inset-top)) 12px 7px;
  gap: 12px;
}
.pdf-bar span {
  flex: 1;
}
.dock {
  border: 1px solid #ffffff19;
  border-radius: 20px;
  bottom: calc(14px + env(safe-area-inset-bottom));
  left: 50%;
  transform: translateX(-50%);
  padding: 7px 10px;
  max-width: 96vw;
  width: max-content;
  text-align: center;
}
button,
select,
input {
  border: none;
  color: inherit;
  background: transparent;
  border-radius: 10px;
  min-height: 38px;
  width: auto;
  padding: 0 10px;
  font: inherit;
  cursor: pointer;
}
select,
option,
input[type="number"] {
  background: #333239;
}
button:enabled:hover,
button[aria-pressed="true"] {
  background: #b6a1ff26;
  color: #dacaff;
}
button:disabled {
  opacity: 0.4;
}
.settings,
.navline {
  justify-content: center;
  gap: 4px;
  flex-wrap: wrap;
}
.navline {
  margin-bottom: 5px;
  flex-wrap: nowrap;
}
input[type="range"] {
  flex: 1;
  min-width: 36px;
  accent-color: #c1aff9;
  padding: 0;
}
input[type="number"] {
  width: 4.6em;
  appearance: textfield;
  text-align: center;
  padding: 0;
}
.mini {
  overflow: auto;
  gap: 4px;
  justify-content: safe center;
  padding-bottom: 6px;
}
.mini button {
  padding: 5px;
  font-size: 12px;
}
@media (max-width: 540px) {
  .dock {
    font-size: 13px;
    padding: 6px;
  }
  .settings > * {
    padding: 0 6px;
  }
  .mini {
    max-width: 88vw;
  }
}
</style>
