<script setup lang="ts">
import FavoriteToast from "../../shared/FavoriteToast.vue";
import FavoriteActions from "../../shared/FavoriteActions.vue";
import {
  defineAsyncComponent,
  ref,
  computed,
  watch,
  onBeforeUnmount,
  onMounted,
} from "vue";

import { useMediaVariants } from "../media/useMediaVariants";
import { useReadingImage } from "../media/useReadingImage";
import { streamMain, mediaUrl, downloadMedia } from "../media/variants";
import { message } from "../../shared/format";
import { type Variant, type Card } from "@yochacha/api-client";
import {
  Notice,
  ChevronLeft,
  ChevronRight,
  X,
  Button,
  RefreshCw,
} from "@yochacha/ui";
import { useViewerSwipe } from "./useViewerSwipe";
import { skinTone } from "../../skinTone";
import { vToneVideo } from "../media/toneVideo";
import ReadingImage from "../media/ReadingImage.vue";
const PdfReader = defineAsyncComponent(() => import("./PdfReader.vue"));
const downloadError = ref(false);
function preview(item: Card, position: number) {
  if (
    position === 0 &&
    item.kind === "image" &&
    item.mainImage &&
    hasImage(mediaUrl(item, item.mainImage))
  )
    return item.mainImage;
  return item.thumbnail;
}
const props = defineProps<{
  user: string;
  items: Card[];
  index: number;
  start?: number;
  total?: number;
}>();
const emit = defineEmits<{ close: []; go: [number] }>();
const { loadVariants, forget, hasImage } = useMediaVariants();
const card = computed(() => props.items[props.index]);
const { url: poster } = useReadingImage(() => {
  const c = card.value;
  return c?.kind === "video" && c.thumbnail ? mediaUrl(c, c.thumbnail) : "";
});
const current = ref<Variant>(),
  error = ref(""),
  video = ref<HTMLVideoElement>(),
  box = ref<HTMLDialogElement>(),
  zoom = ref(false);

const src = computed(() =>
  card.value && current.value ? mediaUrl(card.value, current.value.id) : "",
);
async function download() {
  if (!card.value || !current.value) return;
  const token = generation;
  downloadError.value = false;
  try {
    await downloadMedia(card.value, current.value);
  } catch {
    if (token === generation) downloadError.value = true;
  }
}
let previousOverflow = "";
const videoReady = ref(false);
const loaded = ref(false),
  settled = ref(false),
  revision = ref(0);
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
};
const slides = computed<Slide[]>((prior) =>
  [previous.value, props.index, next.value].flatMap((index, position) => {
    const item = props.items[index];
    return item
      ? [
          {
            item,

            position: position - 1,
            posterId:
              prior?.find((slide) => slide.item.id === item.id)?.posterId ??
              preview(item, position - 1),
          },
        ]
      : [];
  }),
);
const neighbor = (direction: -1 | 1) =>
  direction === 1 ? next.value : previous.value;
const {
  track,
  pointerDown,
  start,
  drag,
  end,
  cancel,
  reset,
  move,
  toggleZoom,
} = useViewerSwipe(
  zoom,
  (direction) => !!props.items[neighbor(direction)],
  (direction) => emit("go", neighbor(direction)),
  () => card.value?.kind === "image",
  () => emit("close"),
);

function stop() {
  if (video.value) {
    video.value.pause();
    video.value.removeAttribute("src");
    video.value.load();
  }
}
function fallback() {
  if (!src.value) return;
  if (card.value) forget(card.value);
  error.value =
    video.value?.error && [3, 4].includes(video.value.error.code)
      ? "当前设备无法播放，请下载视频后查看"
      : "暂时无法显示，访问权限或处理状态可能已变更。";
}
function play() {
  void video.value?.play().catch(() => {});
}
watch(
  [() => card.value?.id, () => card.value?.grant, revision],
  async (_, __, cleanup) => {
    reset();
    generation++;
    downloadError.value = false;
    settled.value = false;

    videoReady.value = false;
    loaded.value = false;
    stop();
    error.value = "";
    current.value = undefined;
    zoom.value = false;
    const c = card.value;
    if (!c) return emit("close");
    const controller = new AbortController();
    cleanup(() => controller.abort());
    try {
      const main = await loadVariants(c, controller.signal);
      if (controller.signal.aborted) return;
      current.value = main;
    } catch (e) {
      if (!controller.signal.aborted) error.value = message(e);
    }
  },
  { immediate: true },
);
onMounted(() => {
  previousOverflow = document.body.style.overflow;
  document.body.style.overflow = "hidden";
  box.value?.showModal();
});
onBeforeUnmount(() => {
  box.value?.close();
  document.body.style.overflow = previousOverflow;
  stop();
});
</script>
<template>
  <dialog
    ref="box"
    class="viewer"
    :class="{ 'image-viewer': card?.kind === 'image' }"
    :aria-label="$t('作品预览')"
    @cancel.prevent="emit('close')"
    @keydown.left="card?.kind !== 'pdf' && move(-1)"
    @keydown.right="card?.kind !== 'pdf' && move(1)"
  >
    <div class="toast-stack">
      <FavoriteToast v-if="card?.kind !== 'pdf'" />
      <Notice v-if="downloadError" tone="error">
        {{ $t("下载失败，请刷新后重试") }}
        <template #action
          ><Button @click="download">{{ $t("重试") }}</Button></template
        >
      </Notice>
    </div>
    <PdfReader
      v-if="card?.kind === 'pdf' && current"
      :key="[user, card.grant, card.id, current.id].join('/')"
      :user="user"
      :card="card"
      :version="current.id"
      @close="emit('close')"
      @download="download"
    />
    <template v-else>
      <header class="row">
        <FavoriteActions v-if="card" :card="card" />
        <Button v-if="current" variant="ghost" @click="download">{{
          $t(card?.kind === "video" ? "下载视频" : "下载图片")
        }}</Button>
        <Button v-if="error" variant="ghost" @click="revision++"
          ><RefreshCw />{{ $t("重试") }}</Button
        >
        <span class="truncate">{{ card?.title }}</span><small
          >{{ (props.start ?? 0) + index + 1 }} /
          {{ total ?? items.length }}</small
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
        @touchstart="start"
        @touchmove="drag"
        @touchend="end"
        @touchcancel="cancel"
      >
        <div ref="track" class="viewer-track">
          <div
            v-for="{ item, position, posterId } in slides"
            :key="item.id"
            class="viewer-slide"
            :class="{ current: position === 0 }"
            aria-hidden="true"
            :style="{ transform: `translate3d(${position * 100}%, 0, 0)` }"
          >
            <ReadingImage
              v-if="posterId"
              :tone="
                position === 0 && !settled && !videoReady ? skinTone : 'off'
              "
              :hidden="
                position === 0 &&
                (settled || (videoReady && !error && item.kind === 'video'))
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
            <p v-else-if="position !== 0" class="muted">
              {{ $t("正在载入…") }}
            </p>
          </div>
          <!-- 邻页只显示海报。当前播放器独立于循环，始终对应单个视频元素。 -->
          <div class="frame" :class="{ zoom }">
            <Notice v-if="error" class="viewer-error" tone="error">{{
              $t(error)
            }}</Notice>
            <video
              v-else-if="src && card?.kind === 'video'"
              :key="src"
              ref="video"
              v-tone-video="skinTone"
              :class="{
                'awaiting-video':
                  !videoReady && poster && !error && skinTone !== 'off',
              }"
              @pointerdown="videoReady = true"
              @focus="videoReady = true"
              @loadeddata="videoReady = true"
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
              v-else-if="src && card?.kind === 'image'"
              :key="src"
              :src="src"
              :tone="skinTone"
              :original-format="current?.mime"
              :direct="streamMain(current)"
              :alt="card?.title"
              draggable="false"
              :class="{ pending: !loaded }"
              @load="ready"
              :retries="3"
              @pointerdown="pointerDown"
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
    </template>
  </dialog>
</template>
