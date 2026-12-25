<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  Notice,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  LayoutGrid,
  RectangleVertical,
  Rows3,
  SelectField,
  SlidersHorizontal,
} from "@yochacha/ui";
import { translate } from "../../locale";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { zoomSteps, type PdfMode } from "./pdfLayout";
import PdfPage from "./PdfPage.vue";

const props = defineProps<{
  doc: PDFDocumentProxy;
  page: number;
  atStart: boolean;
  atEnd: boolean;
  warning: string;
}>();
const emit = defineEmits<{
  jump: [page: number];
  turn: [step: number];
  focusReader: [];
}>();
const panel = defineModel<"settings" | "thumbs" | null>("panel", {
  required: true,
});
const mode = defineModel<PdfMode>("mode", { required: true });
const rtl = defineModel<boolean>("rtl", { required: true });
const cover = defineModel<boolean>("cover", { required: true });
const zoom = defineModel<number>("zoom", { required: true });

const layouts = {
  single: { icon: RectangleVertical, title: "单页" },
  double: { icon: BookOpen, title: "双页" },
  scroll: { icon: Rows3, title: "连续" },
} as const;
const modeOptions = computed(() => [
  { value: "single" as PdfMode, label: translate("单页") },
  { value: "double" as PdfMode, label: translate("双页") },
  { value: "scroll" as PdfMode, label: translate("连续滚动") },
]);
const zoomOptions = computed(() =>
  zoomSteps.map((n) => ({ value: String(n), label: n * 100 + "%" })),
);
function setZoom(value: string) {
  zoom.value = Number(value);
}
const total = computed(() => props.doc.numPages);
const reverse = computed(() => mode.value !== "scroll" && rtl.value);
const thumbs = computed(() =>
  Array.from(
    { length: Math.min(7, total.value) },
    (_, i) => Math.max(1, Math.min(props.page - 3, total.value - 6)) + i,
  ),
);
const strip = ref<HTMLElement>();
watch(
  [strip, () => props.page],
  () => {
    strip.value
      ?.querySelector('[aria-pressed="true"]')
      ?.scrollIntoView({ block: "nearest", inline: "center" });
  },
  { flush: "post" },
);

function commitPage(e: Event) {
  const input = e.target as HTMLInputElement;
  const target = Math.min(
    total.value,
    Math.max(1, Math.round(input.valueAsNumber)),
  );
  if (Number.isFinite(target)) emit("jump", target);
  input.value = String(Number.isFinite(target) ? target : props.page);
}
</script>

<template>
  <div class="dock" :class="{ solo: total === 1, long: total >= 1000 }">
    <div class="capsule pdf-glass">
      <template v-if="total > 1">
        <button
          class="icon-button"
          :aria-label="$t('缩略图')"
          :title="$t('缩略图')"
          :aria-pressed="panel === 'thumbs'"
          @click="panel = panel === 'thumbs' ? null : 'thumbs'"
        >
          <LayoutGrid />
        </button>
        <span class="divider wide" />
        <div class="navigation" :class="{ reverse }">
          <button
            class="icon-button"
            :aria-label="$t('上一页')"
            :disabled="atStart"
            @click="emit('turn', -1)"
          >
            <ChevronLeft />
          </button>
          <input
            class="progress"
            type="range"
            :min="1"
            :max="total"
            :dir="reverse ? 'rtl' : 'ltr'"
            :style="{ '--progress': ((page - 1) / (total - 1)) * 100 + '%' }"
            :value="page"
            :aria-label="$t('页码')"
            @input="
              emit('jump', Number(($event.target as HTMLInputElement).value))
            "
          />
          <label class="page-count">
            <input
              class="page-number"
              type="number"
              inputmode="numeric"
              enterkeyhint="go"
              :aria-label="$t('跳转到页')"
              :min="1"
              :max="total"
              :value="page"
              :style="{
                width: Math.max(2, String(total).length) + 0.15 + 'ch',
              }"
              @focus="($event.target as HTMLInputElement).select()"
              @change="commitPage"
              @keydown.enter.prevent="emit('focusReader')"
            />
            <span>/</span>{{ total }}
          </label>
          <button
            class="icon-button"
            :aria-label="$t('下一页')"
            :disabled="atEnd"
            @click="emit('turn', 1)"
          >
            <ChevronRight />
          </button>
        </div>
        <span class="divider wide" />
        <div class="picker wide" @pointerdown="panel = null">
          <component :is="layouts[mode].icon" />
          <SelectField
            portal-target="dialog.viewer"
            :label="$t('阅读模式')"
            :options="modeOptions"
            v-model="mode"
          />
        </div>
      </template>
      <div
        class="picker"
        :class="{ wide: total > 1 }"
        @pointerdown="panel = null"
      >
        <SelectField
          portal-target="dialog.viewer"
          :label="$t('缩放')"
          :options="zoomOptions"
          :model-value="String(zoom)"
          @update:model-value="setZoom"
        />
      </div>
      <template v-if="total > 1">
        <span class="divider" />
        <button
          class="icon-button"
          :aria-label="$t('阅读设置')"
          :title="$t('阅读设置')"
          :aria-expanded="panel === 'settings'"
          @click="panel = panel === 'settings' ? null : 'settings'"
        >
          <SlidersHorizontal />
        </button>
      </template>
    </div>
    <div class="overlays">
      <Notice v-if="warning" tone="warning" class="pdf-glass">{{
        $t(warning)
      }}</Notice>
      <div v-if="panel === 'thumbs'" ref="strip" class="mini pdf-glass">
        <button
          v-for="n in thumbs"
          :key="n"
          :aria-pressed="page === n"
          @click="emit('jump', n)"
        >
          <PdfPage :doc="doc" :page="n" :width="56" :height="70" small />{{ n }}
        </button>
      </div>
      <section
        v-if="panel === 'settings'"
        class="settings pdf-glass"
        :aria-label="$t('阅读设置')"
      >
        <div class="modes" role="group" :aria-label="$t('阅读模式')">
          <button
            v-for="(layout, id) in layouts"
            :key="id"
            :aria-pressed="mode === id"
            :aria-label="$t(id === 'scroll' ? '连续滚动' : layout.title)"
            @click="mode = id"
          >
            <component :is="layout.icon" />{{ $t(layout.title) }}
          </button>
        </div>
        <div class="setting picker">
          <span>{{ $t("缩放") }}</span>
          <SelectField
            portal-target="dialog.viewer"
            :label="$t('缩放')"
            :options="zoomOptions"
            :model-value="String(zoom)"
            @update:model-value="setZoom"
          />
        </div>
        <button
          v-if="mode !== 'scroll'"
          class="setting"
          role="switch"
          :aria-checked="rtl"
          @click="rtl = !rtl"
        >
          {{ $t("从右向左") }}<span class="toggle" />
        </button>
        <button
          v-if="mode === 'double'"
          class="setting"
          role="switch"
          :aria-checked="cover"
          @click="cover = !cover"
        >
          {{ $t("封面独立") }}<span class="toggle" />
        </button>
      </section>
    </div>
  </div>
</template>
<style scoped src="./pdfDock.css"></style>
