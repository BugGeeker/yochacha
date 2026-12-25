<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { Notice, Button, RotateCcw, ZoomIn, ZoomOut } from "@yochacha/ui";
import { position, type Picture } from "./photos";
import ProfileAvatar from "./ProfileAvatar.vue";

const props = defineProps<{
  source: Picture;
  background: boolean;
  studio?: boolean;
}>();
defineEmits<{ cancel: []; done: [picture: Picture] }>();
const photo = ref({ ...props.source });
const frame = ref<HTMLElement>();
const error = ref("");
const phone = ref(false);
const width = ref(0),
  height = ref(0),
  natural = ref(0);
const bounds = computed(() => {
  const w = width.value,
    h = height.value;
  const rw = (Math.max(w, h * natural.value) * photo.value.zoom) / 100;
  return { w: rw, h: rw / (natural.value || 1) };
});
const style = computed(() => ({
  width: bounds.value.w + "px",
  height: bounds.value.h + "px",
  left: ((width.value - bounds.value.w) * photo.value.x) / 100 + "px",
  top: ((height.value - bounds.value.h) * photo.value.y) / 100 + "px",
}));
function load(event: Event) {
  const img = event.target as HTMLImageElement;
  if (img.naturalWidth * img.naturalHeight > 24_000_000) {
    error.value =
      "请使用不超过 10 MB 和 2400 万像素的静态 JPG、PNG 或 WebP 图片";
    return;
  }
  natural.value = img.naturalWidth / img.naturalHeight;
}
const observer = new ResizeObserver(([entry]) => {
  if (entry) {
    width.value = entry.contentRect.width;
    height.value = entry.contentRect.height;
  }
});
onMounted(() => {
  observer.observe(frame.value!);
  frame.value?.focus({ preventScroll: true });
});
onUnmounted(() => observer.disconnect());
let drag:
  { id: number; x: number; y: number; left: number; top: number } | undefined;
function start(e: PointerEvent) {
  if (!e.isPrimary || e.button !== 0) return;
  frame.value?.setPointerCapture(e.pointerId);
  drag = {
    id: e.pointerId,
    x: e.clientX,
    y: e.clientY,
    left: photo.value.x,
    top: photo.value.y,
  };
}
function clamp(n: number) {
  return Math.max(0, Math.min(100, Math.round(n)));
}
function move(e: PointerEvent) {
  if (!drag || drag.id !== e.pointerId) return;
  const dx = bounds.value.w - width.value,
    dy = bounds.value.h - height.value;
  if (dx > 1)
    photo.value.x = clamp(drag.left - ((e.clientX - drag.x) * 100) / dx);
  if (dy > 1)
    photo.value.y = clamp(drag.top - ((e.clientY - drag.y) * 100) / dy);
}
function keys(e: KeyboardEvent) {
  if (!e.key.startsWith("Arrow")) return;
  e.preventDefault();
  const p = photo.value;
  p.x = clamp(
    p.x + (e.key === "ArrowLeft" ? 3 : e.key === "ArrowRight" ? -3 : 0),
  );
  p.y = clamp(p.y + (e.key === "ArrowUp" ? 3 : e.key === "ArrowDown" ? -3 : 0));
}
</script>
<template>
  <div class="stack">
    <small>{{ $t("拖动图片或使用方向键调整位置") }}</small>
    <div class="crop-stage">
      <div
        ref="frame"
        tabindex="0"
        class="crop"
        :class="{ background, phone, logo: studio && !background }"
        :aria-label="$t('裁剪区域')"
        role="group"
        @pointerdown="start"
        @pointermove="move"
        @lostpointercapture="drag = undefined"
        @keydown="keys"
      >
        <img
          :src="photo.src"
          :style="style"
          :draggable="false"
          alt=""
          @load="load"
          @error="error = '图片读取失败'"
        />
      </div>
    </div>
    <Notice v-if="error" tone="error">{{ $t(error) }}</Notice>
    <div class="inline scale">
      <ZoomOut /><input
        type="range"
        :aria-label="$t('缩放')"
        min="100"
        max="300"
        v-model.number="photo.zoom"
      /><ZoomIn />
      <Button
        variant="ghost"
        @click="Object.assign(photo, { zoom: 100, x: 50, y: 50 })"
        ><RotateCcw />{{ $t("重置") }}</Button
      >
    </div>
    <div v-if="background" class="compare">
      <button
        v-for="mobile in [false, true]"
        :key="String(mobile)"
        type="button"
        :aria-pressed="phone === mobile"
        @click="phone = mobile"
      >
        <small>{{ mobile ? $t("手机端") : $t("桌面端") }}</small>
        <span class="sample">
          <img :src="photo.src" alt="" :style="position(photo)" />
        </span>
      </button>
    </div>
    <div v-else class="inline portraits">
      <small>{{ $t("头像预览") }}</small>
      <ProfileAvatar
        v-for="n in [64, 44, 32]"
        :key="n"
        :style="{ '--portrait': n + 'px' }"
        :photo="photo"
        name=""
        :studio="studio"
      />
    </div>
    <div class="profile-actions inline">
      <Button @click="$emit('cancel')">{{ $t("取消") }}</Button><Button
        variant="primary"
        :disabled="!!error || !natural"
        @click="$emit('done', photo)"
        >{{ $t("完成") }}</Button
      >
    </div>
  </div>
</template>
<style scoped>
.crop-stage {
  display: grid;
  place-items: center;
  position: relative;
  height: clamp(190px, 33dvh, 270px);
  border-radius: 12px;
  background: #101114;
  overflow: hidden;
  isolation: isolate;
}
.crop {
  cursor: move;
  touch-action: none;
  position: relative;
  width: min(218px, 72%, 28dvh);
  aspect-ratio: 1;
  outline: 1.5px solid white;
  outline-offset: 0;
  border-radius: 50%;
  box-shadow: 0 0 0 500px #080a0dcc;
}
.crop.logo {
  border-radius: 24%;
}
.crop.background {
  width: 90%;
  aspect-ratio: 4.3;
  border-radius: 5px;
}
.crop.phone {
  aspect-ratio: 2.2;
  max-width: clamp(366px, 63dvh, 480px);
}
.crop img {
  position: absolute;
  max-width: none;
  z-index: -1;
  pointer-events: none;
  user-select: none;
}
.crop:after {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background:
    linear-gradient(
      90deg,
      transparent 33%,
      #fff5 33%,
      #fff5 33.3%,
      transparent 33.3%,
      transparent 66%,
      #fff5 66%,
      #fff5 66.3%,
      transparent 66.3%
    ),
    linear-gradient(
      0deg,
      transparent 33%,
      #fff5 33%,
      #fff5 33.3%,
      transparent 33.3%,
      transparent 66%,
      #fff5 66%,
      #fff5 66.3%,
      transparent 66.3%
    );
}
.scale input {
  flex: 1;
  min-width: 0;
  accent-color: var(--accent);
  padding: 0;
  border: none;
  height: 44px;
}
.scale .btn {
  padding-inline: 10px;
}
.scale svg {
  flex: none;
}
.portraits {
  flex-wrap: wrap;
  gap: 14px;
}
.compare {
  display: grid;
  grid-template-columns: 4.3fr 2.2fr;
  gap: 20px;
  margin: 0 4px 6px;
  align-items: end;
}
.compare button {
  min-width: 0;
  min-height: 44px;
  text-align: left;
  border-radius: 8px;
}
.compare button[aria-pressed="true"] .sample {
  box-shadow:
    0 0 0 2px var(--panel),
    0 0 0 4px var(--accent);
}
.compare button[aria-pressed="true"] small {
  color: var(--fg);
}
.sample {
  display: block;
  overflow: hidden;
  aspect-ratio: 4.3;
  border-radius: 8px;
  margin-top: 7px;
  background: #111215;
}
.sample img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.compare button + button .sample {
  aspect-ratio: 2.2;
}
</style>
