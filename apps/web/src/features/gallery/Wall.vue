<script setup lang="ts">
import { issueLabel } from "../../shared/format";
import { useRetainedImages } from "../media/useRetainedImages";
import { ref, computed, onMounted, onUnmounted, watch, nextTick } from "vue";
import { type Card } from "@yochacha/api-client";
import ReadingImage from "../media/ReadingImage.vue";
import { listImageId, listImageUrl } from "../media/listImages";
import { Images, Image, Film, Play, ActionMenu } from "@yochacha/ui";
import { videoDuration } from "../media/videoCaption";
import { coverPosition } from "../media/coverPosition";
const props = defineProps<{ items: Card[]; more: boolean }>();
const emit = defineEmits<{
  select: [number];
  edit: [Card, boolean];
  load: [];
}>();
const broken = ref(new Map<string, string>());
const area = ref<HTMLDivElement>(),
  width = ref(0),
  scroll = ref(0),
  height = ref(0);
function measure() {
  if (area.value) {
    width.value = area.value.clientWidth;
    scroll.value = -area.value.getBoundingClientRect().top;
    height.value = window.innerHeight;
  }
}
const observer = new ResizeObserver(measure);
onMounted(() => {
  observer.observe(area.value!);
  window.addEventListener("scroll", measure, { passive: true });
  window.addEventListener("resize", measure);
  measure();
});
onUnmounted(() => {
  observer.disconnect();
  window.removeEventListener("scroll", measure);
  window.removeEventListener("resize", measure);
});
const layout = computed(() => {
  const gap = width.value < 600 ? 12 : 20,
    cols = Math.max(2, Math.floor((width.value + gap) / 238)),
    w = (width.value - (cols - 1) * gap) / cols;
  const levels = Array<number>(cols).fill(0);
  const cards = props.items.map((c, i) => {
    const y = Math.min(...levels),
      col = levels.indexOf(y),
      h = Math.round(
        w *
          Math.min(
            1.65,
            Math.max(0.55, c.width && c.height ? c.height / c.width : 0.8),
          ),
      );
    levels[col] = y + h + gap + (c.creatorId || c.issue ? 65 : 41);
    return {
      i,
      c,
      y,
      h,
      aspect: w / h,
      style: {
        width: w + "px",
        transform: "translate(" + col * (w + gap) + "px," + y + "px)",
      },
    };
  });
  return { cards, end: Math.max(...levels) };
});
const nearby = computed<Set<string>>((previous) => {
  const top = scroll.value - 500;
  const bottom = scroll.value + height.value + 500;
  const ids = new Set<string>();
  for (const p of layout.value.cards) {
    if (p.y + p.h > top && p.y < bottom) ids.add(p.c.id);
  }
  if (previous?.size === ids.size && [...ids].every((id) => previous.has(id)))
    return previous;
  return ids;
});
const { idle, remember } = useRetainedImages(
  () => props.items,
  () => nearby.value,
  true,
);
const visible = computed(() =>
  layout.value.cards.filter(
    (p) => nearby.value.has(p.c.id) || idle.has(p.c.id),
  ),
);
watch(
  [layout, scroll, height, () => props.more],
  async () => {
    await nextTick();
    measure();
    if (props.more && layout.value.end < scroll.value + height.value + 600)
      emit("load");
  },
  { immediate: true },
);
</script>
<template>
  <div class="wall" ref="area" :style="{ height: layout.end + 'px' }">
    <article
      v-for="{ c, i, style, h, aspect } in visible"
      :key="c.id"
      :style="style"
      class="tile"
    >
      <button
        class="preview"
        :style="{ height: h + 'px' }"
        :aria-label="c.title"
        @click="emit('select', i)"
      >
        <ReadingImage
          v-if="listImageId(c) && broken.get(c.id) !== listImageId(c)"
          @load="remember(c, $event)"
          @error="broken.set(c.id, listImageId(c)!)"
          :src="listImageUrl(c)"
          :style="
            c.kind === 'collection'
              ? { objectPosition: coverPosition(c, aspect) }
              : undefined
          "
          loading="lazy"
          decoding="async"
          alt=""
        />
        <component
          v-else
          :is="
            c.kind === 'collection' ? Images : c.kind === 'video' ? Film : Image
          "
        />
        <span v-if="c.kind === 'collection'" class="badge"
          ><Images />{{ c.count }}</span
        >
        <span v-else-if="c.kind === 'video'" class="badge"
          ><Play />{{ videoDuration(c.duration) || $t("视频") }}</span
        >
      </button>
      <div class="row">
        <RouterLink
          v-if="c.kind === 'collection'"
          class="truncate"
          :to="(c.grant ? '/shared/' : '/collections/') + c.id"
          >{{ c.title }}</RouterLink
        >
        <span v-else class="truncate" dir="auto" :title="c.filename ?? c.title">
          {{ c.filename ?? c.title }}
        </span>
        <button
          v-if="broken.get(c.id) === listImageId(c) && !!listImageId(c)"
          @click="broken.delete(c.id)"
        >
          {{ $t("重试") }}
        </button>
        <ActionMenu
          v-if="!c.grant"
          :items="
            c.kind === 'collection'
              ? [
                  { value: 'edit', label: $t('编辑作品集') },
                  { value: 'share', label: $t('共享作品集') },
                ]
              : [{ value: 'edit', label: $t('作品详情') }]
          "
          @select="emit('edit', c, $event === 'share')"
        />
      </div>
      <div class="credit inline" v-if="c.creatorId || c.issue">
        <RouterLink
          v-if="c.creatorId"
          class="truncate"
          :to="'/creators/' + c.creatorId"
          >{{ c.author }}</RouterLink
        >
        <span v-if="c.issue" class="issue">{{ issueLabel(c.issue) }}</span>
      </div>
    </article>
  </div>
</template>
