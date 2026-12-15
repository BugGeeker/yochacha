<script setup lang="ts">
import { ref, computed, watch, onBeforeUnmount } from "vue";
import { streamOriginal, mediaUrl } from "../media/variants";
import { message } from "../../shared/format";
import { type Card, type Variant } from "@yochacha/api-client";
import {
  Button,
  RefreshCw,
  VideoPlayButton,
  type VideoPlayState,
} from "@yochacha/ui";
import { videoDuration, videoName } from "../media/videoCaption";
import { listImageId, useReadingQuality } from "../media/useReadingQuality";
import ReadingImage from "../media/ReadingImage.vue";
import { useMediaVariants } from "../media/useMediaVariants";
const { loadVariants, forget } = useMediaVariants();
const { quality } = useReadingQuality();
const props = defineProps<{
  card: Card;
  time: number;
  paused: boolean;
  near: boolean;
}>();
const emit = defineEmits<{ remember: [number]; open: []; size: [string] }>();
const options = ref<Variant[]>([]),
  choice = ref(0),
  error = ref(""),
  attempt = ref(0),
  video = ref<HTMLVideoElement>();
// 列表已包含已验证的阅读版 ID。加载失败时再查询其他可用版本。
const readingId = computed(() =>
  props.card.kind === "image" && !attempt.value
    ? listImageId(props.card, false)
    : undefined,
);
const src = computed(() => {
  const id = readingId.value ?? options.value[choice.value]?.id;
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
function retry() {
  refreshed = false;
  error.value = "";
  options.value = [];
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
// 重试或更换编码后接续用户发起的播放，兼容不预载元数据的浏览器。
watch(video, (v) => {
  if (v && requested.value) play();
});
watch(
  [
    attempt,
    () => props.card.thumbnail,
    () => listImageId(props.card, false),
    () => (props.card.kind === "image" ? quality.value : null),
  ],
  async ([, , , mode], previous, cleanup) => {
    const changed = previous?.[3] !== mode;
    if (changed) {
      refreshed = false;
      if (attempt.value) {
        attempt.value = 0;
        return;
      }
    }
    if (readingId.value) {
      options.value = [];
      error.value = "";
      return;
    }
    const ctrl = new AbortController();
    cleanup(() => ctrl.abort());
    if (
      !changed &&
      !attempt.value &&
      src.value &&
      !error.value &&
      !["original", "thumb"].includes(
        options.value[choice.value]?.purpose ?? "",
      )
    )
      return;
    error.value = "";
    try {
      const card = props.card;
      const preference = mode ?? "optimized";
      const result = await loadVariants(
        card,
        preference,
        ctrl.signal,
        !!attempt.value,
      );
      if (ctrl.signal.aborted) return;
      if (!result.length && props.card.kind === "video")
        throw Error("暂无可用版本");

      choice.value = 0;
      options.value =
        card.kind === "image" &&
        preference === "original" &&
        result[0]?.purpose === "original"
          ? result.slice(0, 1)
          : result;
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
  if (choice.value + 1 < options.value.length) {
    choice.value++;
  } else if (!refreshed) {
    refreshed = true;
    options.value = [];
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
  <div
    v-if="card.kind === 'video'"
    class="video-stage"
    :class="{ revealed: !showPoster && !error, away: paused }"
  >
    <video
      v-if="src && !error"
      :key="src"
      ref="video"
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
      class="video-poster cover-frame"
      :src="poster"
      alt=""
      draggable="false"
    />
    <div class="video-caption" :aria-hidden="!showCaption">
      <span></span>
      <span v-if="duration" class="video-duration">{{ duration }}</span>
    </div>
    <VideoPlayButton
      :state="state"
      :name="title"
      :visible="!paused"
      @activate="play"
    />
  </div>
  <div v-else-if="error" class="inline">
    <small>{{ $t(error) }}</small>
    <Button @click="retry"><RefreshCw />{{ $t("重试") }}</Button>
  </div>
  <button
    v-else-if="src"
    class="read-image"
    :aria-label="card.title"
    @click="emit('open')"
  >
    <ReadingImage
      :key="src"
      :src="src"
      :direct="streamOriginal(options[choice])"
      :retries="attempt || choice ? 0 : 3"
      :alt="card.title"
      @load="measured"
      @error="fallback"
    />
  </button>
  <button
    v-else-if="card.kind === 'image' && !card.reading"
    class="muted"
    @click="emit('open')"
  >
    {{ $t("正在准备预览，点击查看大图") }}
  </button>
  <small v-else>{{ $t("正在载入…") }}</small>
</template>

<style scoped>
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
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: clamp(12px, 2vw, 20px);
  padding-bottom: clamp(24px, 4vw, 44px);
  background: linear-gradient(to bottom, #08090db8, #08090d59 52%, transparent);
  color: white;
  text-shadow: 0 1px 3px #07080b80;
  font-size: clamp(14px, 1.6vw, 17px);
  font-weight: 550;
  pointer-events: none;
}
.video-duration {
  flex: none;
  padding: 2px 8px;
  border-radius: 6px;
  background: #0b0c11a8;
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
