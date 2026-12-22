<script setup lang="ts">
import FavoriteActions from "../../shared/FavoriteActions.vue";
import { directOrigin } from "../media/variants";
import { useThumbnailLoading, thumbnailGroup } from "./thumbnailLoading";
import { issueLabel } from "../../shared/format";
import { useRetainedImages } from "../media/useRetainedImages";
import { ref, computed, onMounted, onUnmounted, watch, nextTick } from "vue";
import { type Card } from "@yochacha/api-client";
import ReadingImage from "../media/ReadingImage.vue";
import { listImageId, listImageUrl } from "../media/listImages";
import { Images, Image, Film, Play, ActionMenu, Check } from "@yochacha/ui";
import { videoDuration } from "../media/videoCaption";
import { coverPosition } from "../media/coverPosition";
import { useFavorites } from "../../shared/favorites";
const { active, folder, removeFromFolder } = useFavorites();
const props = defineProps<{
  items: Card[];
  presentation?: string;
  more: boolean;
  previous: boolean;
  collection: boolean;
  restoring?: string;
  picked?: ReadonlySet<string>;
  deletable?: boolean;
}>();
const emit = defineEmits<{
  select: [number];
  edit: [Card, boolean];
  delete: [Card];
  load: [];
  previous: [];
}>();
function choose(c: Card, value: string) {
  if (value === "delete") emit("delete", c);
  else emit("edit", c, value === "share");
}
const directThumbnail = useThumbnailLoading(() => props.items);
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
    cols = Math.max(
      2,
      Math.floor(
        (width.value + gap) / (props.presentation === "book" ? 350 : 238),
      ),
    ),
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
    // Reserve the second line in the masonry layout before any tiles mount.
    const split = w < 212 && !!c.creatorId && !!c.studioId;
    const lines = split ? 2 : c.creatorId || c.studioId || c.issue ? 1 : 0;
    const caption = lines ? 37 + lines * 24 : 41;
    levels[col] = y + h + gap + caption;
    return {
      i,
      c,
      y,
      h,
      split,
      aspect: w / h,
      // Resolve only mounted tiles. Keep the prop stable while scrolling.
      group: computed(() =>
        !directThumbnail(c) && directOrigin()
          ? thumbnailGroup(props.items, i, directThumbnail)
          : undefined,
      ),
      style: {
        width: w + "px",
        transform: "translate(" + col * (w + gap) + "px," + y + "px)",
      },
    };
  });
  return { cards, end: Math.max(...levels) };
});
const nearby = computed<Set<string>>((previous) => {
  // Before the first measurement the columns have no usable width.
  if (!width.value) return new Set<string>();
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
watch(
  () => props.items,
  (items) => {
    if (!broken.value.size) return;
    const live = new Set(items.map((c) => c.id));
    for (const id of broken.value.keys())
      if (!live.has(id)) broken.value.delete(id);
  },
);
const visible = computed(() =>
  layout.value.cards.filter(
    (p) =>
      nearby.value.has(p.c.id) ||
      idle.has(p.c.id) ||
      p.c.id === props.restoring,
  ),
);
watch(
  [layout, scroll, height, () => props.more, () => props.previous],
  async () => {
    await nextTick();
    measure();
    if (props.previous && scroll.value < 600) emit("previous");
    else if (props.more && layout.value.end < scroll.value + height.value + 600)
      emit("load");
  },
  { immediate: true },
);
</script>
<template>
  <div class="wall" ref="area" :style="{ height: layout.end + 'px' }">
    <article
      v-for="{ c, i, style, h, aspect, group, split } in visible"
      :key="c.id"
      :style="style"
      :id="collection ? 'read-' + c.id : undefined"
      :data-reading="collection ? c.id : undefined"
      class="tile"
    >
      <button
        class="preview"
        :aria-pressed="picked?.has(c.id)"
        :class="{ 'is-picked': picked?.has(c.id) }"
        :style="{ height: h + 'px' }"
        :aria-label="c.title"
        @click="emit('select', i)"
      >
        <ReadingImage
          v-if="listImageId(c) && broken.get(c.id) !== listImageId(c)"
          @load="remember(c, $event)"
          @error="broken.set(c.id, listImageId(c)!)"
          :src="listImageUrl(c)"
          :direct="directThumbnail(c)"
          :group="group.value"
          :style="
            c.pdfPages || presentation === 'book'
              ? { objectFit: 'contain' }
              : c.kind === 'collection'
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
        <span v-if="picked" class="pick-indicator"
          ><Check v-if="picked.has(c.id)"
        /></span>
        <span v-if="c.kind === 'collection'" class="badge"
          ><Images />{{ c.count }}</span
        >
        <span v-else-if="c.kind === 'pdf'" class="badge"
          ><template v-if="presentation === 'periodical' && c.publicationYear"
            >{{ c.publicationYear }} ·
            {{ c.edition ? issueLabel(c.edition) : "PDF" }} · </template
          ><template v-else>PDF · </template>{{ c.pdfPages }}
          {{ $t("页") }}</span
        >
        <span v-else-if="c.kind === 'video'" class="badge"
          ><Play />{{ videoDuration(c.duration) || $t("视频") }}</span
        >
      </button>
      <FavoriteActions
        v-if="!picked && (c.kind === 'video' || c.kind === 'collection')"
        :card="c"
        overlay
      />
      <div class="row">
        <RouterLink
          v-if="c.kind === 'collection'"
          class="truncate"
          :to="(c.grant ? '/shared/' : '/collections/') + c.id"
          @click.exact.prevent="emit('select', i)"
          >{{ c.title }}</RouterLink
        >
        <span v-else class="truncate" dir="auto" :title="c.filename ?? c.title">
          {{ active || c.kind === "pdf" ? c.title : (c.filename ?? c.title) }}
        </span>
        <button
          v-if="broken.get(c.id) === listImageId(c) && !!listImageId(c)"
          @click="broken.delete(c.id)"
        >
          {{ $t("重试") }}
        </button>
        <ActionMenu
          v-if="active && folder && !picked"
          :items="[{ value: 'remove', label: $t('从此收藏夹移除') }]"
          @select="removeFromFolder(c, folder)"
        />
        <ActionMenu
          v-else-if="!active && !c.grant && !picked"
          :items="
            c.kind === 'collection'
              ? [
                  { value: 'edit', label: $t('编辑作品集') },
                  { value: 'share', label: $t('共享作品集') },
                ]
              : [
                  { value: 'edit', label: $t('作品详情') },
                  ...(deletable
                    ? [{ value: 'delete', label: $t('删除作品') }]
                    : []),
                ]
          "
          @select="choose(c, $event)"
        />
      </div>
      <div
        v-if="c.creatorId || c.studioId || c.issue"
        class="credit"
        :class="{ split }"
      >
        <div v-if="c.creatorId" class="by-creator">
          <RouterLink
            class="truncate"
            :title="c.author ?? undefined"
            :to="'/creators/' + c.creatorId"
            >{{ c.author }}</RouterLink
          >
          <RouterLink
            v-if="c.creatorCount && c.creatorCount > 1"
            class="co-count"
            :to="'/collections/' + c.id"
            :aria-label="$t('{count} 位创作者', { count: c.creatorCount })"
            ><span>+{{ c.creatorCount - 1 }}</span></RouterLink
          >
        </div>
        <div v-if="c.studioId || c.issue" class="publication">
          <RouterLink
            v-if="c.studioId"
            class="truncate"
            :title="c.studio ?? undefined"
            :to="{ path: '/creators', query: { studio: c.studioId } }"
            >{{ c.studio }}</RouterLink
          >
          <span
            v-if="c.issue"
            class="issue truncate"
            :title="issueLabel(c.issue)"
            >{{ issueLabel(c.issue) }}</span
          >
        </div>
      </div>
    </article>
  </div>
</template>

<style scoped>
.preview.is-picked {
  box-shadow: 0 0 0 3px var(--accent);
}
.pick-indicator {
  position: absolute;
  left: 9px;
  top: 9px;
  width: 23px;
  height: 23px;
  display: grid;
  place-items: center;
  border: 1.5px solid white;
  border-radius: 7px;
  background: #14151a8a;
  color: white;
}
.is-picked .pick-indicator {
  background: var(--primary, #6668d8);
}
.pick-indicator svg {
  width: 17px;
  height: 17px;
}
</style>
