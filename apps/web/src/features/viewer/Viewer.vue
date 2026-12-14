<script setup lang="ts">
import { ref, computed, watch, onBeforeUnmount, onMounted } from "vue";
import { downloadOriginal } from "../media/distribution";
import { useMediaVariants } from "../media/useMediaVariants";
import { useReadingImage } from "../media/useReadingImage";
import { streamOriginal, mediaUrl } from "../media/variants";
import { message } from "../../shared/format";
import { type Variant, type Card } from "@yochacha/api-client";
import { ChevronLeft, ChevronRight, X, Button, RefreshCw } from "@yochacha/ui";
import { useViewerSwipe } from "./useViewerSwipe";
import ReadingImage from "../media/ReadingImage.vue";
import { useReadingQuality } from "../media/useReadingQuality";
const { quality: listQuality } = useReadingQuality();
const downloadError = ref(false);
function preview(item: Card, position: number) {
  if (item.kind === "image" && listQuality.value === "original") {
    const original = item.originalImage ?? item.reading;
    return original && hasImage(mediaUrl(item, original)) ? original : null;
  }
  if (
    position === 0 &&
    item.kind === "image" &&
    item.reading &&
    hasImage(mediaUrl(item, item.reading))
  )
    return item.reading;
  return item.thumbnail;
}
const props = defineProps<{ items: Card[]; index: number }>();
const emit = defineEmits<{ close: []; go: [number] }>();
const { loadVariants, forget, hasImage } = useMediaVariants();
const card = computed(() => props.items[props.index]);
const { url: poster } = useReadingImage(() => {
  const c = card.value;
  return c?.kind === "video" && c.thumbnail ? mediaUrl(c, c.thumbnail) : "";
});
const variants = ref<Variant[]>([]),
  choice = ref(0),
  error = ref(""),
  video = ref<HTMLVideoElement>(),
  box = ref<HTMLDialogElement>(),
  zoom = ref(false);
const current = computed(() => variants.value[choice.value]);
const src = computed(() =>
  card.value && current.value ? mediaUrl(card.value, current.value.id) : "",
);
const original = computed(() =>
  variants.value.find((v) => v.purpose === "original"),
);
async function saveOriginal() {
  if (!card.value || !original.value) return;
  const token = generation;
  downloadError.value = false;
  const ext =
    original.value.mime.split("/")[1]?.replace(/[^a-z0-9]/gi, "") || "bin";
  const name = card.value.title.replace(/[\/]/g, "-").slice(0, 120);
  try {
    await downloadOriginal(
      mediaUrl(card.value, original.value.id),
      name.toLowerCase().endsWith("." + ext) ? name : name + "." + ext,
    );
  } catch {
    if (token === generation) downloadError.value = true;
  }
}
let previousOverflow = "";
let switched = false;
let resume = 0;
let autoplay = true;
const loaded = ref(false),
  settled = ref(false),
  revision = ref(0),
  degraded = ref(false);
let generation = 0;
async function ready(event: Event) {
  const img = event.target as HTMLImageElement;
  const token = generation;
  const active = () =>
    token === generation && img.isConnected && img.closest(".frame") !== null;
  try {
    await img.decode();
  } catch {
    if (active() && !img.naturalWidth) {
      fallback();
      return;
    }
  }
  if (!active()) return;
  requestAnimationFrame(() => {
    if (!active()) return;
    loaded.value = true;
    requestAnimationFrame(async () => {
      if (!active()) return;
      await Promise.allSettled(img.getAnimations().map((a) => a.finished));
      if (active()) settled.value = true;
    });
  });
}

function adjacent(direction: -1 | 1) {
  let index = props.index + direction;
  while (props.items[index]?.kind === "collection") index += direction;
  return index;
}
const previous = computed(() => adjacent(-1));
const next = computed(() => adjacent(1));
// Keep the incoming slide's decoded preview mounted until the original is ready.
type Slide = {
  item: Card;
  position: number;
  posterId: Card["thumbnail"];
  quality: string;
};
const slides = computed<Slide[]>((prior) =>
  [previous.value, props.index, next.value].flatMap((index, position) => {
    const item = props.items[index];
    return item
      ? [
          {
            item,
            quality: listQuality.value,
            position: position - 1,
            posterId:
              prior?.find(
                (slide) =>
                  slide.item.id === item.id &&
                  slide.quality === listQuality.value,
              )?.posterId ?? preview(item, position - 1),
          },
        ]
      : [];
  }),
);
const neighbor = (direction: -1 | 1) =>
  direction === 1 ? next.value : previous.value;
const { track, start, drag, end, cancel, reset, move, toggleZoom } =
  useViewerSwipe(
    zoom,
    (direction) => !!props.items[neighbor(direction)],
    (direction) => emit("go", neighbor(direction)),
  );

function stop() {
  if (video.value) {
    video.value.pause();
    video.value.removeAttribute("src");
    video.value.load();
  }
}
function switchVersion(automatic = false) {
  const v = video.value;
  if (v) {
    if (v.readyState > 0) {
      resume = v.currentTime;
      if (!automatic) autoplay = !v.paused;
    }
    stop();
  }
  switched = automatic;
  choice.value = 1 - choice.value;
  error.value = "";
}
function fallback() {
  if (!src.value) return;
  if (card.value) forget(card.value);
  if (
    !switched &&
    variants.value.length > 1 &&
    (card.value?.kind !== "image" || listQuality.value !== "original")
  ) {
    if (card.value?.kind === "image") degraded.value = true;
    switchVersion(true);
  } else error.value = "暂时无法显示，访问权限或处理状态可能已变更。";
}
function play() {
  const v = video.value;
  if (v) {
    if (resume && resume < v.duration) v.currentTime = resume;
    if (autoplay) void v.play().catch(() => {});
  }
}
watch(
  [() => card.value?.id, revision],
  async (_, __, cleanup) => {
    reset();
    generation++;
    downloadError.value = false;
    settled.value = false;
    degraded.value = false;
    loaded.value = false;
    stop();
    error.value = "";
    choice.value = 0;
    variants.value = [];
    switched = false;
    zoom.value = false;
    resume = 0;
    autoplay = true;
    const c = card.value;
    if (!c) return emit("close");
    const controller = new AbortController();
    cleanup(() => controller.abort());
    try {
      const quality = c.kind === "video" ? "optimized" : "original";
      const options = await loadVariants(c, quality, controller.signal);
      if (controller.signal.aborted) return;
      variants.value = options;
      if (!variants.value.length) throw Error("暂无可用版本");
    } catch (e) {
      if (!controller.signal.aborted) error.value = message(e);
    }
  },
  { immediate: true },
);
onMounted(() => {
  previousOverflow = document.body.style.overflow;
  box.value?.showModal();
  document.body.style.overflow = "hidden";
});
onBeforeUnmount(() => {
  document.body.style.overflow = previousOverflow;
  box.value?.close();
  stop();
});
</script>
<template>
  <dialog
    ref="box"
    class="viewer"
    :aria-label="$t('作品预览')"
    @cancel.prevent="emit('close')"
    @keydown.left="move(-1)"
    @keydown.right="move(1)"
  >
    <header class="row">
      <Button v-if="original" variant="ghost" @click="saveOriginal">{{
        $t("下载原件")
      }}</Button>
      <Button
        v-if="degraded || (error && card?.kind === 'image')"
        variant="ghost"
        @click="revision++"
        ><RefreshCw />{{ $t("重试原图") }}</Button
      >
      <span class="truncate">{{ card?.title }}</span><small
        >{{ index + 1 }} / {{ items.length }}</small
      >
      <Button
        v-if="current && card?.kind === 'video' && variants.length > 1"
        variant="ghost"
        @click="switchVersion()"
        ><RefreshCw />{{
          current.purpose === "h264" ? "H.264" : current.purpose.toUpperCase()
        }}</Button
      >
      <button
        autofocus
        class="icon"
        :aria-label="$t('关闭预览')"
        @click="emit('close')"
      >
        <X />
      </button>
    </header>
    <div
      class="viewer-viewport"
      @touchstart.passive="start"
      @touchmove="drag"
      @touchend="end"
      @touchcancel="cancel"
    >
      <div ref="track" class="viewer-track">
        <div
          v-for="{ item, position, posterId } in slides"
          :key="item.id"
          class="viewer-slide"
          aria-hidden="true"
          :style="{ transform: `translate3d(${position * 100}%, 0, 0)` }"
        >
          <ReadingImage
            v-if="posterId"
            :hidden="
              position === 0 && (settled || (!!src && item.kind === 'video'))
            "
            class="viewer-preview"
            :style="
              item.kind === 'image' && item.width
                ? { maxWidth: item.width + 'px' }
                : undefined
            "
            alt=""
            draggable="false"
            :src="mediaUrl(item, posterId)"
          />
          <p v-else-if="position !== 0" class="muted">{{ $t("正在载入…") }}</p>
        </div>
        <!-- 邻页只显示海报。当前播放器独立于循环，始终对应单个视频元素。 -->
        <div class="frame" :class="{ zoom }">
          <p v-if="downloadError" class="viewer-error" role="alert">
            {{ $t("原件下载失败，请刷新后重试") }}
          </p>
          <p v-if="error" class="viewer-error" role="alert">{{ $t(error) }}</p>
          <video
            v-else-if="src && card?.kind === 'video'"
            :key="src"
            ref="video"
            :poster="poster || undefined"
            controls
            playsinline
            preload="auto"
            :src="src"
            @loadedmetadata="play"
            @error="fallback"
            @keydown.stop
          />
          <ReadingImage
            v-else-if="src"
            :key="src"
            :src="src"
            :direct="listQuality !== 'original' && streamOriginal(current)"
            :alt="card?.title"
            draggable="false"
            :class="{ pending: !loaded }"
            @load="ready"
            :retries="choice ? 0 : 3"
            @click="toggleZoom"
            @error="fallback"
          />
          <p v-else-if="!card?.thumbnail">{{ $t("正在载入…") }}</p>
        </div>
      </div>
    </div>
    <button
      class="prev icon"
      :aria-label="$t('上一个')"
      :disabled="!items[previous]"
      @click="move(-1)"
    >
      <ChevronLeft /></button
    ><button
      class="next icon"
      :aria-label="$t('下一个')"
      :disabled="!items[next]"
      @click="move(1)"
    >
      <ChevronRight />
    </button>
  </dialog>
</template>
