<script setup lang="ts">
import { computed, ref } from "vue";
import { CheckBoxField, SelectField, SlidersHorizontal } from "@yochacha/ui";
import type {
  ImageSettings,
  Quality,
  VideoSettings,
} from "@yochacha/api-client";
import { imageFormats, videoFormats, qualities } from "../../shared/processing";
import { translate as t } from "../../locale";
defineProps<{
  images: number;
  videos: number;
  imageTypes: string;
  videoTypes: string;
}>();
const image = defineModel<ImageSettings>("image", { required: true });
const video = defineModel<VideoSettings>("video", { required: true });
const widths = [1280, 1920, 2560, 3840];
const resolutions = [2160, 1440, 1080, 720];
const emptyValue = "\u0000";
const custom = ref(
  !!image.value.maxWidth && !widths.includes(image.value.maxWidth),
);
const widthMode = computed({
  get: () =>
    custom.value
      ? "custom"
      : image.value.maxWidth
        ? String(image.value.maxWidth)
        : emptyValue,
  set: (v: string) => {
    const value = v === emptyValue ? "" : v;
    custom.value = value === "custom";
    image.value.maxWidth = custom.value
      ? (image.value.maxWidth ?? 2048)
      : value
        ? Number(value)
        : null;
  },
});
const widthOptions = computed(() => [
  { value: emptyValue, label: t("不限宽度") },
  ...widths.map((w) => ({ value: String(w), label: `${w} px` })),
  { value: "custom", label: t("自定义") },
]);
const largeAvif = computed(
  () => image.value.format === "avif" && image.value.maxWidth == null,
);
const avifOptions = computed(() => [
  { value: emptyValue, label: t("自动") },
  { value: "efficient", label: t("速度优先 · 4:2:0") },
  { value: "detail", label: t("色彩优先 · 4:4:4") },
]);
function setAvifMode(value: string) {
  image.value.avifMode =
    value === "detail" || value === "efficient" ? value : null;
}
const resolutionOptions = computed(() => [
  { value: emptyValue, label: t("原分辨率") },
  ...resolutions.map((r) => ({ value: String(r), label: `${r}p` })),
]);
const qualityOptions = computed(() => [
  { value: emptyValue, label: t("自动") },
  ...Object.entries(qualities).map(([value, label]) => ({
    value,
    label: t(label),
  })),
]);
function setResolution(value: string) {
  video.value.resolution = value === emptyValue ? null : Number(value);
}
function setQuality(value: string) {
  video.value.quality = value === emptyValue ? null : (value as Quality);
}
const unchanged = computed(
  () =>
    image.value.format === "original" &&
    image.value.maxWidth == null &&
    image.value.quality == null,
);
</script>
<template>
  <section v-if="images" class="options" :aria-label="$t('图片')">
    <h3>
      <span>{{ $t("图片处理") }}</span><small>{{ imageTypes }}</small>
    </h3>
    <div class="formats">
      <button
        v-for="(label, key) in imageFormats"
        :key="key"
        :aria-pressed="image.format === key"
        @click="image.format = key"
      >
        {{ $t(label) }}
      </button>
    </div>
    <details>
      <summary>
        <span>{{
          unchanged
            ? $t("不做调整")
            : [
                image.maxWidth ? image.maxWidth + " px" : $t("不限宽度"),
                image.quality ? $t("画质") + " " + image.quality : $t("自动"),
              ].join(" · ")
        }}</span><b><SlidersHorizontal aria-hidden="true" />{{ $t("调整") }}</b>
      </summary>
      <div class="fields">
        <div class="width">
          <div class="field-stack">
            <span>{{ $t("最大宽度") }}</span>
            <SelectField
              :label="$t('最大宽度')"
              :options="widthOptions"
              v-model="widthMode"
            />
          </div>
          <input
            v-if="custom"
            type="number"
            inputmode="numeric"
            min="1"
            max="16384"
            required
            :aria-label="$t('自定义宽度')"
            :value="image.maxWidth"
            @input="
              image.maxWidth = ($event.target as HTMLInputElement).valueAsNumber
            "
          />
        </div>
        <div class="quality">
          <CheckBoxField
            :model-value="image.quality != null"
            :label="$t('画质')"
            @update:model-value="image.quality = $event ? 85 : null"
          />
          <div class="row" v-if="image.quality != null">
            <input
              type="range"
              min="1"
              max="100"
              :aria-label="$t('图片画质')"
              v-model.number="image.quality"
            /><output>{{ image.quality }}</output>
          </div>
          <small v-else>{{ unchanged ? $t("保持原样") : $t("自动") }}</small>
        </div>
        <div v-if="largeAvif" class="field-stack">
          <span>{{ $t("大图编码") }}</span>
          <SelectField
            :label="$t('大图编码')"
            :options="avifOptions"
            :model-value="image.avifMode ?? emptyValue"
            @update:model-value="setAvifMode"
          />
        </div>
      </div>
      <small>{{
        $t("只缩小，不放大。原图调整后保持原格式，PNG 仅调整无损压缩。")
      }}</small>
    </details>
    <small v-if="largeAvif">
      {{ $t("1600 万像素及以上的基线 JPEG") }} ·
      {{
        (image.avifMode ?? (image.quality == null ? "efficient" : "detail")) ===
        "detail"
          ? $t("色彩优先 · 4:4:4")
          : $t("速度优先 · 4:2:0")
      }}
    </small>
    <small
      v-if="
        image.format !== 'original' &&
        imageTypes.includes(imageFormats[image.format])
      "
      >{{
        $t(
          image.quality == null
            ? "同格式且宽度符合要求的图片将直接保留，不重复压缩。"
            : "已指定画质，同格式的图片也会重新编码。",
        )
      }}</small
    >
  </section>
  <section v-if="videos" class="options" :aria-label="$t('视频')">
    <h3>
      <span>{{ $t("视频处理") }}</span><small>{{ videoTypes }}</small>
    </h3>
    <div class="formats">
      <button
        v-for="(label, key) in videoFormats"
        :key="key"
        :aria-pressed="video.format === key"
        @click="video.format = key"
      >
        {{ $t(label) }}
      </button>
    </div>
    <details v-if="video.format !== 'original'">
      <summary>
        <span
          >{{ video.resolution ? video.resolution + "p" : $t("原分辨率") }} ·
          {{ video.quality ? t(qualities[video.quality]) : $t("自动") }}</span
        ><b><SlidersHorizontal aria-hidden="true" />{{ $t("调整") }}</b>
      </summary>
      <div class="fields">
        <div class="field-stack">
          <span>{{ $t("最大分辨率") }}</span>
          <SelectField
            :label="$t('最大分辨率')"
            :options="resolutionOptions"
            :model-value="
              video.resolution ? String(video.resolution) : emptyValue
            "
            @update:model-value="setResolution"
          />
        </div>
        <div class="field-stack">
          <span>{{ $t("画质") }}</span>
          <SelectField
            :label="$t('画质')"
            :options="qualityOptions"
            :model-value="video.quality || emptyValue"
            @update:model-value="setQuality"
          />
        </div>
      </div>
    </details>
    <small v-if="video.format !== 'original' && !video.quality">{{
      $t("已符合要求的 MP4 将直接保留，其他视频按均衡画质转换。")
    }}</small>
    <small v-if="video.format !== 'h264'">{{
      $t("设备不支持播放时，可下载文件。")
    }}</small>
  </section>
</template>
<style scoped>
.options {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
}
h3 {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 12px;
}
h3 span {
  flex: none;
}
h3 small {
  font-weight: 400;
  font-variant-numeric: tabular-nums;
  text-align: right;
}
.formats {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  padding: 4px;
  gap: 3px;
  background: var(--surface-input);
  box-shadow: inset 0 0 0 1px var(--line);
  border-radius: var(--radius-pill);
}
.formats button {
  min-height: 36px;
  border-radius: var(--radius-pill);
  color: var(--muted);
  font-size: 14px;
  font-weight: 550;
  overflow-wrap: anywhere;
}
.formats button:hover {
  background: #ffffff0d;
  color: white;
}
.formats button[aria-pressed="true"] {
  background: var(--surface-selected);
  color: white;
}
summary {
  display: flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  min-height: 44px;
  justify-content: flex-end;
  font-size: 13px;
  color: var(--muted);
  list-style: none;
}
summary::-webkit-details-marker {
  display: none;
}
summary b {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
  margin-left: 12px;
  color: var(--accent);
  font-weight: 500;
}
summary:hover b,
details[open] summary b {
  color: var(--fg);
}
@media (min-width: 641px) {
  /* Keep the format switch beside the summary while expanded fields span the row. */
  .formats,
  details {
    grid-area: 2 / 1;
    align-self: start;
  }
  .formats {
    width: 52%;
    z-index: 1;
  }
  summary {
    margin-left: calc(52% + 12px);
  }
}
.fields {
  display: grid;
  gap: 14px;
  grid-template-columns: repeat(auto-fit, minmax(min(180px, 100%), 1fr));
  margin: 10px 0;
}
.width,
.fields label:not(.row),
.field-stack,
.quality {
  display: grid;
  gap: 6px;
  align-content: start;
  min-width: 0;
}
.fields input,
.fields select,
.fields :deep(.yo-select-trigger) {
  min-width: 0;
  width: 100%;
  accent-color: var(--accent);
}
.fields :deep(.yo-select-trigger) {
  min-height: var(--form-control-height);
}
.fields :deep(.yo-select-trigger span) {
  overflow: hidden;
  text-overflow: ellipsis;
}
.fields input[type="range"] {
  padding: 0;
  border: 0;
  height: 44px;
  margin: 0;
}
.quality :deep(.yo-checkbox) {
  min-height: 44px;
  margin-block: -12px;
}
output {
  color: var(--accent);
  font-variant-numeric: tabular-nums;
  min-width: 3ch;
}
@media (pointer: coarse) {
  .formats button {
    min-height: 44px;
  }
}
@media (max-width: 640px) {
  summary {
    justify-content: space-between;
    margin: -10px 0 -6px;
  }
  .fields select,
  .fields input,
  .fields :deep(.yo-select-trigger) {
    font-size: 16px;
  }
}
</style>
