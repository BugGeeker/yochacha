<script setup lang="ts">
import { ref, computed, watch, onBeforeUnmount } from "vue";
import { streamMain, mediaUrl, downloadMedia } from "../media/variants";
import { message } from "../../shared/format";
import FavoriteActions from "../../shared/FavoriteActions.vue";
import { type Card, type Variant } from "@yochacha/api-client";
import {
  Notice,
  Button,
  RefreshCw,
  VideoPlayButton,
  type VideoPlayState,
} from "@yochacha/ui";
import { videoDuration, videoName } from "../media/videoCaption";
import { listImageId, listImageUrl } from "../media/listImages";
import { skinTone } from "../../skinTone";
import { vToneVideo } from "../media/toneVideo";
import ReadingImage from "../media/ReadingImage.vue";
import { useMediaVariants } from "../media/useMediaVariants";
const { loadVariants, forget } = useMediaVariants();
const props = defineProps<{
  card: Card;
  time: number;
  paused: boolean;
  near: boolean;
  visible: boolean;
  settled: boolean;
  pixels: number;
}>();
const emit = defineEmits<{
  remember: [number];
  open: [];
  size: [string];
  loaded: [Event];
}>();
const main = ref<Variant>(),
  unsupported = ref(false),
  error = ref(""),
  attempt = ref(0),
  video = ref<HTMLVideoElement>();
// 阅读页可直接使用主文件 ID，失败时重新获取最新信息。
const readingId = computed(() =>
  props.card.kind === "image" && !attempt.value
    ? listImageId(props.card, false)
    : undefined,
);
const src = computed(() => {
  if (readingId.value) return listImageUrl(props.card, false, props.pixels);
  const id = main.value?.id;
  return id ? mediaUrl(props.card, id) : "";
});
let resume = props.time,
  refreshed = false;
const controls = ref(false);
const measuredDuration = ref<number | null>(null);
const duration = computed(
  () =>
    videoDuration(props.card.duration) || videoDuration(measuredDuration.value),
);
const title = computed(() => videoName(props.card.title));
const showPoster = ref(!resume || !!props.card.thumbnail);
const poster = computed(() =>
  props.card.thumbnail ? mediaUrl(props.card, props.card.thumbnail) : undefined,
);
// Only a slow, visible photo needs a second request. A thumbnail must never
// count as a decoded reading image for offscreen retention or measurement.
const photo = ref<"loading" | "preview" | "ready">("loading");
// Keep the decoded node during a resolution change of the same main image.
const decoded = ref("");
const sources = computed(() =>
  decoded.value && decoded.value !== src.value
    ? [decoded.value, src.value]
    : [src.value],
);
watch([src, readingId], ([url, id], [, previousId]) => {
  if (!id || id !== previousId) decoded.value = "";
  photo.value = url && url === decoded.value ? "ready" : "loading";
});
function ready(url: string) {
  if (url !== src.value) return;
  decoded.value = url;
  photo.value = "ready";
}
function retryDecode(url: string) {
  if (url !== src.value || decoded.value !== url) return;
  decoded.value = "";
  photo.value = "preview";
}
watch(
  [src, () => props.visible, photo],
  ([url, visible, state], _, cleanup) => {
    if (
      !url ||
      !visible ||
      decoded.value ||
      state !== "loading" ||
      props.card.kind !== "image"
    )
      return;
    const timer = window.setTimeout(() => (photo.value = "preview"), 400);
    cleanup(() => clearTimeout(timer));
  },
  { immediate: true },
);
function loaded(event: Event) {
  measured(event);
  emit("loaded", event);
}
const phase = ref<VideoPlayState>(resume ? "paused" : "ready");
const state = computed(() =>
  error.value ? "error" : !src.value ? "loading" : phase.value,
);
const showCaption = computed(
  () =>
    !props.paused &&
    (showPoster.value || state.value === "paused" || state.value === "error"),
);
const requested = computed(
  () => phase.value === "loading" || phase.value === "playing",
);
async function download() {
  if (main.value)
    try {
      await downloadMedia(props.card, main.value);
    } catch {
      error.value = "下载失败，请刷新后重试";
    }
}
function retry() {
  unsupported.value = false;
  refreshed = false;
  error.value = "";
  main.value = undefined;
  attempt.value++;
}
function save() {
  const v = video.value;
  if (v && v.readyState > 0 && !v.error) {
    resume = v.ended ? 0 : v.currentTime;
    emit("remember", resume);
  }
}
function play() {
  if (props.paused) return;
  if (error.value) {
    phase.value = "loading";
    retry();
    return;
  }
  const v = video.value;
  if (!v) return;
  // 在点击事件内绑定媒体源，避免浏览器在滑过无海报视频时探测 MP4。
  if (!v.hasAttribute("src")) v.src = src.value;
  controls.value = true;
  phase.value = "loading";
  void v.play().catch(() => {
    if (v === video.value && !v.error && v.paused && requested.value) onPause();
  });
}
function playing() {
  if (props.paused) return pause();
  if (!video.value || video.value.paused) return;
  controls.value = true;
  showPoster.value = false;
  phase.value = "playing";
}
function waiting() {
  if (video.value && !video.value.paused) phase.value = "loading";
}
function onPause() {
  const v = video.value;
  if (!v?.hasAttribute("src") || v.error || !v.paused) return;
  save();
  phase.value = v.ended ? "ended" : "paused";
  if (v.ended) {
    controls.value = false;
    showPoster.value = true;
  }
}
function pause() {
  const v = video.value;
  if (v && !v.paused) v.pause();
  if (!requested.value) return;
  if (v) onPause();
  else phase.value = "paused";
}
function measured(event: Event) {
  const el = event.target;
  if (el instanceof HTMLImageElement && el.naturalWidth)
    emit("size", el.naturalWidth + "/" + el.naturalHeight);
  if (el instanceof HTMLVideoElement && el.videoWidth) {
    measuredDuration.value = el.duration;
    emit("size", el.videoWidth + "/" + el.videoHeight);
    if (resume && resume < el.duration) el.currentTime = resume;
  }
}
// 重试后接续用户发起的播放，兼容不预载元数据的浏览器。
watch(video, (v) => {
  if (v && requested.value) play();
});
watch(
  [attempt, () => props.card.thumbnail, () => listImageId(props.card, false)],
  async (_, __, cleanup) => {
    if (props.card.kind === "pdf" || readingId.value) {
      main.value = undefined;
      error.value = "";
      return;
    }
    const ctrl = new AbortController();
    cleanup(() => ctrl.abort());
    error.value = "";
    try {
      const result = await loadVariants(
        props.card,
        ctrl.signal,
        !!attempt.value,
      );
      if (ctrl.signal.aborted) return;
      main.value = result;
    } catch (e) {
      if (!ctrl.signal.aborted) error.value = message(e);
    }
  },
  { immediate: true },
);
function fallback() {
  forget(props.card);
  if (!src.value) return;
  if (video.value?.currentTime) resume = video.value.currentTime;
  if (requested.value) phase.value = "loading";
  if (video.value?.error && [3, 4].includes(video.value.error.code)) {
    unsupported.value = true;
    error.value = "当前设备无法播放，请下载视频后查看";
    return;
  }
  if (!refreshed) {
    refreshed = true;
    main.value = undefined;
    attempt.value++;
  } else error.value = "暂时无法显示，请检查处理状态";
}
watch(
  () => props.paused,
  (paused) => {
    if (paused) pause();
  },
);
function releaseVideo() {
  const v = video.value;
  if (!v?.hasAttribute("src")) return;
  save();
  v.pause();
  v.removeAttribute("src");
  v.load();
}
watch(
  () => props.near,
  (near) => {
    if (near || props.card.kind !== "video") return;
    releaseVideo();
    controls.value = false;
    showPoster.value = true;
    if (phase.value !== "ended") phase.value = resume ? "paused" : "ready";
  },
);
onBeforeUnmount(releaseVideo);
</script>
<template>
  <button v-if="card.kind === 'pdf'" class="pdf-entry" @click="emit('open')">
    <ReadingImage v-if="poster" :src="poster" tone="off" alt="" />
    <span>{{ card.title }} · PDF · {{ card.pdfPages }} {{ $t("页") }}</span>
  </button>
  <div
    v-else-if="card.kind === 'video'"
    class="video-stage"
    :class="{ revealed: !showPoster && !error, away: paused }"
  >
    <video
      v-if="src && !error"
      :key="src"
      ref="video"
      v-tone-video="visible && !showPoster ? skinTone : 'off'"
      :class="{ 'cover-frame': !poster && !controls }"
      playsinline
      :controls="controls"
      preload="none"
      @play="paused ? pause() : waiting()"
      @playing="playing"
      @waiting="waiting"
      @pause="onPause"
      @timeupdate="save"
      @ended="onPause"
      @error="fallback"
      @loadedmetadata="measured"
    />
    <ReadingImage
      v-if="poster"
      :tone="visible && showPoster ? skinTone : 'off'"
      class="video-poster cover-frame"
      :src="poster"
      alt=""
      draggable="false"
    />
    <div class="video-caption" :aria-hidden="!showCaption">
      <span v-if="duration" class="video-duration">{{ duration }}</span>
      <FavoriteActions
        v-if="showPoster && !paused && !error"
        class="video-cover-actions"
        :card="card"
      />
    </div>
    <div v-if="unsupported" class="unsupported" role="alert">
      <span>{{ $t(error) }}</span>
      <Button @click="download">{{ $t("下载视频") }}</Button>
      <Button @click="retry">{{ $t("重试") }}</Button>
    </div>
    <VideoPlayButton
      v-else
      :state="state"
      :name="title"
      :visible="!paused"
      @activate="play"
    />
  </div>
  <Notice v-else-if="error" tone="error">
    {{ $t(error) }}
    <template #action
      ><Button @click="retry"><RefreshCw />{{ $t("重试") }}</Button></template
    >
  </Notice>
  <button
    v-else-if="src"
    class="read-image"
    :aria-busy="photo !== 'ready'"
    :aria-label="card.title"
    @click="emit('open')"
  >
    <template v-if="photo === 'preview'">
      <small class="muted">{{ $t("正在载入…") }}</small>
      <ReadingImage
        v-if="poster && poster !== src"
        :src="poster"
        :retries="0"
        class="read-preview"
        alt=""
      />
    </template>
    <ReadingImage
      v-for="source in sources"
      :key="source"
      :src="source"
      :tone="visible ? skinTone : 'off'"
      :original-format="main?.mime ?? card.filename ?? card.title"
      :direct="streamMain(main)"
      :retries="attempt ? 0 : 3"
      :alt="card.title"
      wait-for-decode
      :settled="settled && source === src"
      @load="loaded"
      @decoded="ready(source)"
      @decode-error="retryDecode(source)"
      @error="source === src && fallback()"
    />
  </button>
  <button
    v-else-if="card.kind === 'image' && !card.mainImage"
    class="muted"
    @click="emit('open')"
  >
    {{ $t("正在准备预览，点击查看大图") }}
  </button>
  <small v-else>{{ $t("正在载入…") }}</small>
</template>

<style scoped>
.pdf-entry {
  position: relative;
  width: 100%;
  height: 100%;
  background: #151419;
  cursor: zoom-in;
}
.pdf-entry :deep(img) {
  object-fit: contain;
  width: 100%;
  height: 100%;
}
.pdf-entry span {
  position: absolute;
  bottom: 18px;
  left: 50%;
  transform: translateX(-50%);
  border-radius: var(--radius-pill);
  background: var(--glass);
  border: 1px solid var(--glass-edge);
  -webkit-backdrop-filter: var(--glass-filter);
  backdrop-filter: var(--glass-filter);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 10px 16px;
  color: white;
  max-width: 94%;
  width: max-content;
}

.unsupported {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  align-content: center;
  gap: 8px;
  background: var(--glass-panel);
  padding: 10px;
  text-align: center;
}
.unsupported span {
  flex-basis: 100%;
}

.video-stage {
  position: absolute;
  inset: 0;
  overflow: hidden;
}
.video-poster {
  pointer-events: none;
}
.video-caption {
  position: absolute;
  inset: 0 0 auto;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 8px;
  padding-bottom: clamp(24px, 4vw, 44px);
  background: linear-gradient(to bottom, #08090db8, #08090d59 52%, transparent);
  color: white;
  text-shadow: 0 1px 3px #07080b80;
  font-size: clamp(14px, 1.6vw, 17px);
  font-weight: 550;
  pointer-events: none;
}
.video-cover-actions {
  pointer-events: auto;
}
.video-duration {
  flex: none;
  padding: 2px 8px;
  border-radius: var(--radius-pill);
  background: var(--glass-badge);
  font-size: clamp(12px, 1.3vw, 14px);
  font-variant-numeric: tabular-nums;
}
.video-caption[aria-hidden="true"],
.revealed .video-poster {
  opacity: 0;
}
@media (prefers-reduced-motion: no-preference) {
  .video-caption {
    transition:
      opacity 180ms ease,
      transform 280ms var(--motion-out);
  }
  .video-caption[aria-hidden="true"] {
    transform: translateY(-6px);
  }
  .cover-frame {
    transition:
      transform 440ms var(--motion-out),
      opacity 200ms ease;
  }
  .video-stage.away .cover-frame {
    transform: scale(1.055);
  }
  .video-stage:not(.revealed):has(.read-play:focus-visible) .cover-frame {
    transform: scale(1.035);
  }
  @media (hover: hover) and (pointer: fine) {
    .video-stage:not(.revealed):has(.read-play:enabled:hover) .cover-frame {
      transform: scale(1.035);
    }
  }
  .video-stage:not(.revealed):has(.read-play:enabled:is(:active, .pressing))
    .cover-frame {
    transform: scale(1.065);
    transition-duration: 120ms;
  }
  .video-stage:not(.revealed):has(.read-play[data-state="loading"])
    .cover-frame {
    transform: scale(1.04);
  }
  .video-stage.revealed .video-poster {
    transform: scale(1.065);
  }
  @starting-style {
    .cover-frame {
      transform: scale(1.055);
      opacity: 0;
    }
  }
}
</style>
