<script setup lang="ts">
import { useRetainedImages } from "../media/useRetainedImages";
import { locale } from "../../locale";
import { useViewport } from "./useViewport";
import { ArrowUp, ScanEye } from "@yochacha/ui";
import { type Card } from "@yochacha/api-client";
import ReadingMedia from "./ReadingMedia.vue";
const props = defineProps<{
  album?: Card;
  items: Card[];
  more: boolean;
  covered: boolean;
}>();
const emit = defineEmits<{
  top: [];
  select: [number];
  load: [];
  progress: [index: number, fraction: number];
}>();
const { near, visible, recentVideos, root, tail, times, sizes } = useViewport(
  props,
  () => emit("load"),
  (i, f) => emit("progress", i, f),
);
const { idle, remember } = useRetainedImages(
  () => props.items,
  () => near,
  false,
);
</script>
<template>
  <section class="reader" :aria-label="$t('连续阅读')" ref="root">
    <article
      v-for="(item, i) in items"
      :id="'read-' + item.id"
      :key="item.id"
      v-memo="[
        locale,
        item,
        i,
        near.has(item.id),
        idle.has(item.id),
        recentVideos.has(item.id),
        visible.has(item.id),
        covered,
        sizes.get(item.id),
      ]"
      :data-reading="item.id"
      @load.capture="item.kind === 'image' && remember(item, $event)"
      :data-kind="item.kind"
    >
      <div
        class="sheet"
        :style="{
          aspectRatio:
            item.width && item.height
              ? item.width + '/' + item.height
              : (sizes.get(item.id) ?? '3/2'),
        }"
      >
        <ReadingMedia
          v-if="
            near.has(item.id) || idle.has(item.id) || recentVideos.has(item.id)
          "
          :key="item.grant ?? item.id"
          :near="near.has(item.id)"
          :visible="!covered && visible.has(item.id)"
          :card="item"
          :time="times.get(item.id) ?? 0"
          @remember="times.set(item.id, $event)"
          :paused="covered || (item.kind === 'video' && !visible.has(item.id))"
          @size="(!item.width || !item.height) && sizes.set(item.id, $event)"
          @open="emit('select', i)"
        />
      </div>
      <button
        v-if="item.kind === 'video' && near.has(item.id)"
        class="icon video-expand"
        :aria-label="$t('放大预览')"
        @click="emit('select', i)"
      >
        <ScanEye />
      </button>
    </article>
  </section>
  <div ref="tail" class="reading-end">
    <RouterLink
      v-if="album?.creatorId"
      :to="'/creators/' + album.creatorId"
      class="truncate"
      >{{
        $t("查看 {name} 的全部作品", { name: album.author ?? "" })
      }}</RouterLink
    >
    <button class="inline" @click="emit('top')">
      <ArrowUp />{{ $t("回到顶部") }}
    </button>
  </div>
</template>
