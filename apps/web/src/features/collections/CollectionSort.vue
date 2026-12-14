<script setup lang="ts">
import ReadingImage from "../media/ReadingImage.vue";
import { computed, ref, watch } from "vue";
import { VueDraggable, type DraggableEvent } from "vue-draggable-plus";
import { Check, Film, Image, ScanEye, GripVertical } from "@yochacha/ui";
import { mediaUrl, playback } from "../media/variants";
import { listImageUrl, useReadingQuality } from "../media/useReadingQuality";
const { quality } = useReadingQuality();
import { type Card } from "@yochacha/api-client";
const props = defineProps<{
  items: Card[];
  selected: Set<string>;
  disabled: boolean;
  picking: boolean;
  cover?: string;
}>();
const dragging = defineModel<string>("dragging");
const emit = defineEmits<{
  drop: [Card[]];
  toggle: [number, boolean];
  preview: [number];
  pick: [string];
}>();
const motion = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 160;
const dragged = computed(() =>
  props.items.find((c) => c.id === dragging.value),
);
const full = ref(""),
  right = ref(false),
  bottom = ref(false);
let suppressUntil = 0;
function start(event: DraggableEvent<Card>) {
  dragging.value = event.item.dataset.asset;
  const { x, y, width, height } = event.item.getBoundingClientRect();
  right.value = x + width / 2 < innerWidth / 2;
  bottom.value = y + height / 2 < innerHeight / 2;
}
function end() {
  suppressUntil = performance.now() + 180;
  dragging.value = undefined;
}
watch(dragged, (card, _, cleanup) => {
  full.value = "";
  if (!card) return;
  const place = (e: PointerEvent) => {
    right.value = e.clientX < innerWidth / 2;
    bottom.value = e.clientY < innerHeight / 2;
  };
  const touch = (e: TouchEvent) => {
    const p = e.touches[0];
    if (p) {
      right.value = p.clientX < innerWidth / 2;
      bottom.value = p.clientY < innerHeight / 2;
    }
  };
  window.addEventListener("pointermove", place, { passive: true });
  window.addEventListener("touchmove", touch, { passive: true });
  const ctrl = new AbortController();
  // 短拖动只用完整比例的缩略图，停留时按会话取大图。视频始终显示静态海报。
  const timer = window.setTimeout(async () => {
    if (card.kind !== "image" || quality.value === "original") return;
    try {
      const first = (await playback(card, ctrl.signal))[0];
      if (first && !ctrl.signal.aborted) full.value = mediaUrl(card, first.id);
    } catch {
      /* 保留可用的预览 */
    }
  }, 240);
  cleanup(() => {
    ctrl.abort();
    clearTimeout(timer);
    window.removeEventListener("pointermove", place);
    window.removeEventListener("touchmove", touch);
  });
});
function click(event: MouseEvent, c: Card, i: number) {
  if (performance.now() < suppressUntil || dragging.value) return;
  if (props.picking) emit("pick", c.id);
  else if (
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    props.selected.size
  )
    emit("toggle", i, event.shiftKey);
  else emit("preview", i);
}
</script>
<template>
  <VueDraggable
    class="edit-grid"
    :model-value="items"
    @update:model-value="emit('drop', $event)"
    :disabled="disabled || picking"
    :animation="motion"
    :delay="220"
    :delay-on-touch-only="true"
    :touch-start-threshold="6"
    :fallback-tolerance="5"
    :force-fallback="true"
    :fallback-on-body="false"
    handle=".sort-handle, .caption"
    ghost-class="sort-ghost"
    fallback-class="moving-card"
    @start="start"
    @end="end"
  >
    <article
      v-for="(c, i) in items"
      :key="c.id"
      class="sort-item"
      :class="{ chosen: selected.has(c.id) }"
      :data-asset="c.id"
    >
      <div class="photo">
        <button
          type="button"
          class="sort-handle"
          :disabled="disabled"
          :aria-label="
            (picking
              ? $t('选作封面 ')
              : selected.size
                ? $t('切换选择 ')
                : $t('查看全图 ')) + c.title
          "
          @click="click($event, c, i)"
          @contextmenu.prevent
        >
          <ReadingImage
            v-if="listImageUrl(c)"
            :src="listImageUrl(c)"
            loading="lazy"
            decoding="async"
            draggable="false"
            alt=""
          />
          <component v-else :is="c.kind === 'video' ? Film : Image" />
        </button>
        <button
          v-if="!picking"
          type="button"
          class="pick"
          role="checkbox"
          :aria-checked="selected.has(c.id)"
          :aria-label="$t('选择 ') + c.title"
          :disabled="disabled"
          @click="emit('toggle', i, $event.shiftKey)"
        >
          <span><Check v-if="selected.has(c.id)" /></span>
        </button>
        <button
          type="button"
          class="peek"
          :aria-label="$t('放大预览 ') + c.title"
          :disabled="disabled"
          @click="emit('preview', i)"
        >
          <ScanEye />
        </button>
        <span v-if="cover === c.id" class="cover-label">{{ $t("封面") }}</span>
        <span v-if="c.kind === 'video'" class="video-label"
          ><Film />{{ $t("视频") }}</span
        >
      </div>
      <div class="caption">
        <small>{{ String(i + 1).padStart(2, "0") }}</small><span
          class="truncate"
          :title="c.title"
          >{{ c.title }}</span
        ><GripVertical aria-hidden="true" />
      </div>
    </article>
  </VueDraggable>
  <aside
    v-if="dragged"
    aria-hidden="true"
    class="drag-preview"
    :class="{ right, bottom }"
  >
    <div>
      <img v-if="listImageUrl(dragged)" :src="listImageUrl(dragged)" alt="" />
      <img v-if="full" class="full" :src="full" alt="" @error="full = ''" />
    </div>
    <span class="truncate">{{ dragged.title }}</span>
    <small v-if="selected.has(dragged.id) && selected.size > 1"
      >{{ $t("移动") }} {{ selected.size }} {{ $t("项") }}</small
    >
  </aside>
</template>
<style scoped>
.edit-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 154px), 1fr));
  gap: 20px 14px;
  user-select: none;
  -webkit-user-select: none;
}
.sort-item {
  min-width: 0;
  scroll-margin-block: 170px 36px;
}
.photo {
  position: relative;
  aspect-ratio: 1;
  border-radius: 10px;
  background: var(--panel);
}
.sort-handle {
  width: 100%;
  height: 100%;
  display: grid;
  place-items: center;
  overflow: hidden;
  border-radius: inherit;
  cursor: grab;
  -webkit-touch-callout: none;
  touch-action: pan-y;
  color: var(--muted);
}
.sort-handle:active {
  cursor: grabbing;
}
.sort-handle img {
  width: 100%;
  height: 100%;
  min-height: 0;
  min-width: 0;
  object-fit: cover;
  pointer-events: none;
  transition: transform 0.2s ease;
}
.photo::after {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: inherit;
  box-shadow: inset 0 0 0 1px #ffffff12;
  pointer-events: none;
}
.chosen .photo::after {
  box-shadow: inset 0 0 0 2px var(--accent);
  background: #797dec1f;
}
.chosen .caption,
.chosen .caption small {
  color: var(--accent);
}
.pick,
.peek {
  position: absolute;
  top: 0;
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  z-index: 1;
}
.pick {
  left: 0;
}
.peek {
  right: 0;
  transition: opacity 0.14s;
}
.pick span,
.peek svg {
  border-radius: 6px;
  background: #111218a8;
  color: #fff;
  display: grid;
  place-items: center;
  backdrop-filter: blur(8px);
}
.pick span {
  border: 1.5px solid #fffe;
  width: 20px;
  height: 20px;
}
.pick svg {
  width: 14px;
  height: 14px;
  stroke-width: 3;
}
.chosen .pick span {
  background: var(--button);
  border-color: #d8d9ff;
}
.peek svg {
  padding: 5px;
  width: 27px;
  height: 27px;
}
.video-label,
.cover-label {
  pointer-events: none;
  position: absolute;
  bottom: 9px;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 3px 7px;
  border-radius: 5px;
  color: white;
  background: #13141bdd;
  backdrop-filter: blur(8px);
  font-size: 11px;
}
.cover-label {
  left: 9px;
}
.video-label {
  right: 9px;
}
.video-label svg {
  width: 13px;
  height: 13px;
}
.caption {
  cursor: grab;
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  padding: 8px 2px 0;
  font-size: 12px;
  color: #c6c7d0;
}
.caption small {
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.caption svg {
  margin-left: auto;
  color: var(--muted);
  width: 14px;
  opacity: 0.56;
}
.sort-ghost {
  opacity: 0.3;
}
.moving-card {
  opacity: 0.7 !important;
}
.drag-preview {
  position: fixed;
  pointer-events: none;
  left: 20px;
  top: 86px;
  z-index: 8;
  padding: 8px;
  border-radius: 12px;
  background: var(--panel);
  border: 1px solid #ffffff26;
  box-shadow: 0 12px 42px #0008;
  width: min(32vw, 410px);
}
.drag-preview.right {
  left: auto;
  right: 20px;
}
.drag-preview div {
  position: relative;
  height: min(46dvh, 480px);
  background: var(--bg);
  border-radius: 6px;
  overflow: hidden;
}
.drag-preview img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.drag-preview .full {
  background: var(--bg);
}
.drag-preview span {
  display: block;
  font-size: 12px;
  padding: 6px 3px 0;
}
@media (hover: hover) and (pointer: fine) {
  .peek {
    opacity: 0;
  }
  .photo:hover .peek,
  .photo:focus-within .peek {
    opacity: 1;
  }
  .photo:hover .sort-handle img {
    transform: scale(1.025);
  }
}
@media (max-width: 660px) {
  .edit-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 14px 10px;
  }
  .caption {
    gap: 5px;
  }
  .caption svg {
    display: none;
  }
  .drag-preview,
  .drag-preview.right {
    left: 50%;
    right: auto;
    transform: translateX(-50%);
    top: calc(8px + env(safe-area-inset-top));
    width: min(64vw, 275px);
  }
  .drag-preview.bottom {
    top: auto;
    bottom: calc(8px + env(safe-area-inset-bottom));
  }
  .drag-preview div {
    height: 30dvh;
  }
}
@media (prefers-reduced-motion: no-preference) {
  .photo::after,
  .pick span {
    transition:
      background-color 0.16s,
      border-color 0.16s,
      box-shadow 0.18s;
  }
  .pick svg {
    animation: checked 0.18s var(--motion-out);
  }
  .drag-preview div {
    animation: checked 0.16s var(--motion-out);
  }
}
@keyframes checked {
  from {
    opacity: 0;
    transform: scale(0.8);
  }
}
</style>
