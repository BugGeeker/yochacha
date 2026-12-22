<script setup lang="ts">
import { computed } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  Bookmark,
  Heart,
  Folder,
  Plus,
  Button,
  ActionMenu,
  CheckBoxField,
  SelectField,
  ArrowLeft,
} from "@yochacha/ui";
import type { Card } from "@yochacha/api-client";
import { useFavorites } from "../../shared/favorites";
import { listImageUrl } from "../media/listImages";
import { translate } from "../../locale";
const props = defineProps<{ items: Card[] }>();
const { folders, folder, current, prompt, picked } = useFavorites();
const route = useRoute(),
  router = useRouter();
const choices = [
  {
    key: "kind",
    label: "类型",
    values: [
      ["all", "全部类型"],
      ["image", "图片"],
      ["video", "视频"],
      ["collection", "作品集"],
    ],
  },
  {
    key: "source",
    label: "来源",
    values: [
      ["all", "全部来源"],
      ["own", "自己的作品"],
      ["shared", "与我共享"],
    ],
  },
  {
    key: "order",
    label: "排序",
    values: [
      ["recent", "最近收藏"],
      ["oldest", "最早收藏"],
      ["name", "名称升序"],
      ["reverse", "名称降序"],
    ],
  },
] as const;
const filters = computed(() =>
  choices.map(({ key, label, values }) => ({
    key,
    label: translate(label),
    options: values.map(([value, text]) => ({ value, label: translate(text) })),
    selected:
      values.find(([value]) => value === route.query[key])?.[0] ?? values[0][0],
  })),
);
function filter(key: string, value: string) {
  void router.replace({
    query: { ...route.query, [key]: value === "all" ? undefined : value },
  });
}
function manage(key: string) {
  if (current.value && (key === "rename" || key === "delete"))
    prompt.value = { mode: key, folder: current.value };
}
const all = computed(
  () =>
    props.items.length > 0 && props.items.every((c) => picked.value?.has(c.id)),
);
function selectAll() {
  picked.value = new Set(
    all.value ? [] : props.items.slice(0, 1000).map((c) => c.id),
  );
}
</script>
<template>
  <section class="favorite-shelf">
    <div class="row heading">
      <div class="inline name">
        <Button
          v-if="folder"
          variant="ghost"
          class="icon"
          :aria-label="$t('返回我的收藏')"
          @click="router.push('/favorites')"
        >
          <ArrowLeft />
        </Button>
        <h1 class="truncate">
          {{ folder ? (current?.name ?? $t("我喜欢的作品")) : $t("我的收藏") }}
        </h1>
        <ActionMenu
          v-if="current?.name"
          :items="[
            { value: 'rename', label: $t('重命名收藏夹') },
            { value: 'delete', label: $t('删除收藏夹') },
          ]"
          @select="manage"
        />
      </div>
      <Button v-if="!folder" @click="prompt = { mode: 'create' }"
        ><Plus />{{ $t("新建收藏夹") }}</Button
      >
      <Button
        v-else-if="current?.name && !picked && items.length"
        @click="picked = new Set()"
        >{{ $t("批量移动") }}</Button
      >
    </div>
    <div class="shelf" v-if="!folder">
      <RouterLink
        class="folder"
        v-for="d in folders"
        :key="d.id"
        :to="'/favorites/' + d.id"
      >
        <div class="cover" :class="{ likes: !d.name }">
          <img
            v-if="d.preview?.thumbnail"
            :src="listImageUrl(d.preview)"
            loading="lazy"
            alt=""
          />
          <Folder v-else-if="d.name" /><Heart v-else />
          <span v-if="!d.name && d.preview?.thumbnail"><Heart /></span>
        </div>
        <div class="truncate">
          <strong class="truncate">{{
            d.name ?? $t("我喜欢的作品")
          }}</strong><small>{{
            $t("{count} 项作品", { count: d.count })
          }}</small>
        </div>
      </RouterLink>
    </div>
    <div class="tools inline" v-if="!picked">
      <h2 v-if="!folder" class="inline"><Bookmark />{{ $t("全部收藏") }}</h2>
      <SelectField
        v-for="group in filters"
        :key="group.key"
        :label="group.label"
        :options="group.options"
        :model-value="group.selected"
        @update:model-value="filter(group.key, $event)"
      />
    </div>
    <div v-else class="batch inline">
      <CheckBoxField
        :label="$t('全选已加载')"
        :model-value="all"
        :disabled="items.length > 1000"
        @update:model-value="selectAll"
      />
      <small>{{ $t("已选 {count} 项", { count: picked.size }) }}</small>
      <Button
        variant="primary"
        :disabled="!picked.size"
        @click="prompt = { mode: 'move', source: folder, ids: [...picked] }"
        >{{ $t("移动") }}</Button
      >
      <Button variant="ghost" @click="picked = undefined">{{
        $t("取消")
      }}</Button>
    </div>
  </section>
</template>
<style scoped>
.name {
  min-width: 0;
}
h1 {
  min-width: 0;
}
.shelf {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(226px, 100%), 1fr));
  gap: 12px;
  margin: 0 0 26px;
}
.folder {
  display: flex;
  gap: 14px;
  align-items: center;
  text-decoration: none;
  color: var(--fg);
  padding: 10px;
  border-radius: 16px;
  background: var(--surface-input);
  border: 1px solid var(--glass-edge);
  min-width: 0;
}
.folder:hover {
  background: var(--surface-hover);
  border-color: var(--accent);
}
.cover {
  flex: none;
  position: relative;
  display: grid;
  place-items: center;
  width: 72px;
  aspect-ratio: 1;
  background: linear-gradient(145deg, #49456b, #2b293b);
  border-radius: 11px;
  color: #cec9ff;
  overflow: hidden;
}
.cover.likes {
  background: linear-gradient(140deg, #9a3954, #492334);
  color: #ffabc0;
}
.cover.likes svg {
  fill: currentColor;
}
.cover span {
  display: grid;
  position: absolute;
  bottom: 4px;
  right: 4px;
  padding: 5px;
  border-radius: 50%;
  background: #270e1ac9;
}
.cover span svg {
  width: 15px;
  height: 15px;
}
.cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  position: absolute;
  inset: 0;
}
strong {
  display: block;
  font-size: 15px;
}
small {
  display: block;
  color: var(--muted);
  font-size: 13px;
  margin-top: 5px;
}
.tools,
.batch {
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 16px;
}
.tools h2 {
  margin-right: auto;
  font-size: 17px;
}
.tools h2 svg {
  color: var(--accent);
}
.tools :deep(.yo-select-trigger) {
  min-width: 0;
  max-width: 100%;
}
.batch {
  padding: 10px;
  position: sticky;
  top: 68px;
  z-index: 3;
  background: var(--surface-dialog);
  border-radius: 14px;
}
.batch small {
  margin: 0 auto 0 0;
}
.favorite-shelf:has(.batch) {
  display: contents;
}
@media (max-width: 680px) {
  .shelf {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
  }
  .folder {
    flex-direction: column;
    align-items: stretch;
    gap: 9px;
    padding: 8px;
  }
  .cover {
    width: 100%;
    aspect-ratio: 1.8;
  }
  .tools h2 {
    width: 100%;
  }
  .tools {
    gap: 5px;
  }
  .tools :deep(.yo-select-trigger) {
    flex: 1 1 0;
    gap: 4px;
    padding-inline: 8px;
  }
  .tools :deep(.yo-select-trigger svg) {
    flex: none;
  }
}
</style>
