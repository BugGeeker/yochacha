<script setup lang="ts">
import { watch, ref, onMounted, onUnmounted } from "vue";
import {
  Button,
  EyeOff,
  Image,
  ImageOff,
  PanelLeft,
  ArrowLeft,
  Search,
  Upload,
} from "@yochacha/ui";
import { imagesHidden, toggleImagesHidden } from "../../shared/imageVisibility";
import type { Mode } from "./useGalleryRoute";
const props = defineProps<{
  cid: string;
  pid: string;
  byStudio: boolean;
  inStudio: boolean;
  reading: boolean;
  count: number;
  directory: boolean;
  mode: Mode;
  progress: number;
}>();
const emit = defineEmits<{ toggle: []; back: []; mask: []; upload: [] }>();
const query = defineModel<string>("query", { required: true });
const readingFill = ref<HTMLElement>();
const collapsed = ref(false);
let previous = 0,
  travel = 0;
function update() {
  const range = document.documentElement.scrollHeight - innerHeight;
  const y = Math.max(0, Math.min(scrollY, range));
  if (readingFill.value && !(props.cid && props.reading && props.count))
    readingFill.value.style.transform =
      "scaleX(" + (range > 0 ? y / range : 0) + ")";
  const delta = y - previous;
  previous = y;
  travel = travel * delta < 0 ? delta : travel + delta;
  if (y < 24 || travel <= -24) collapsed.value = false;
  else if (travel >= 24) collapsed.value = true;
}
watch(() => [props.cid, props.reading, props.count], update, { flush: "post" });
const resize = new ResizeObserver(update);
onMounted(() => {
  previous = scrollY;
  update();
  resize.observe(document.body);
  window.addEventListener("scroll", update, { passive: true });
  window.addEventListener("resize", update);
});
onUnmounted(() => {
  resize.disconnect();
  window.removeEventListener("scroll", update);
  window.removeEventListener("resize", update);
});
defineExpose({
  setProgress(fraction: number) {
    if (readingFill.value)
      readingFill.value.style.transform = `scaleX(${fraction})`;
  },
});
</script>
<template>
  <header class="toolbar row" :class="{ collapsed }">
    <span ref="readingFill" class="reading-fill" aria-hidden="true" />
    <div class="inline">
      <button
        class="icon mobileOnly"
        :aria-label="$t('打开导航')"
        @click="emit('toggle')"
      >
        <PanelLeft />
      </button>
      <Button
        v-if="cid || pid || inStudio || byStudio"
        class="back-trigger"
        variant="ghost"
        :aria-label="$t('返回')"
        @click="emit('back')"
        ><ArrowLeft /><span class="desktop">{{ $t("返回") }}</span></Button
      >
      <small v-if="cid && reading && count" class="progress"
        >{{ progress }} / {{ count }}</small
      >
      <label v-else-if="!cid && mode !== 'shared'" class="search"
        ><Search /><input
          type="search"
          :placeholder="
            pid
              ? $t('搜作品')
              : byStudio
                ? $t('搜索厂牌')
                : directory
                  ? $t('搜索创作者')
                  : $t('搜索名称或创作者')
          "
          :aria-label="byStudio ? $t('搜索厂牌') : $t('搜索名称或创作者')"
          v-model="query"
      /></label>
      <span v-else-if="mode === 'shared'" class="muted desktop">{{
        $t("只读访问")
      }}</span>
    </div>
    <div class="inline">
      <slot name="reading-tools" />
      <button
        class="icon"
        :title="$t(imagesHidden ? '显示图片' : '隐藏图片')"
        :aria-label="$t(imagesHidden ? '显示图片' : '隐藏图片')"
        :aria-pressed="imagesHidden"
        @click="toggleImagesHidden"
      >
        <ImageOff v-if="imagesHidden" /><Image v-else />
      </button>
      <button
        class="icon"
        :title="$t('快速隐藏 (Shift + Esc)')"
        :aria-label="$t('快速隐藏')"
        @click="emit('mask')"
      >
        <EyeOff />
      </button>
      <Button
        class="import-trigger"
        variant="ghost"
        :title="$t('导入')"
        :aria-label="$t('导入')"
        @click="emit('upload')"
        ><Upload /><span class="desktop">{{ $t("导入") }}</span></Button
      >
    </div>
  </header>
</template>
