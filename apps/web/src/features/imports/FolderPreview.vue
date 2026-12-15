<script setup lang="ts">
import { computed, ref, nextTick, watch } from "vue";
import { Button, CreatorField, ChevronRight, X } from "@yochacha/ui";
import type { Creator, Summary } from "@yochacha/api-client";
import { collectionLabel } from "../../shared/format";
import { translate as t } from "../../locale";
import type { FolderRow, Destination } from "./folders";
const props = defineProps<{
  folders: FolderRow[];
  albums: Summary[];
  creators: Creator[];
  busy: boolean;
}>();
defineEmits<{ remove: [id: string] }>();
const pageSize = 10;
const start = ref(0),
  expanded = ref("");
const compact = computed(() => props.folders.length > 4);
const visible = computed(() =>
  props.folders.slice(start.value, start.value + pageSize),
);
const targets = computed(
  () =>
    new Map(props.albums.map((a) => ["existing:" + a.id, collectionLabel(a)])),
);
function destination(g: Destination) {
  if (g.mode === "new")
    return [g.creator, g.title || t("请填写作品集名称")]
      .filter(Boolean)
      .join(" / ");
  return targets.value.get(g.mode) ?? t("不分组");
}
watch(
  () => props.folders.length,
  (n) => {
    if (n <= start.value) start.value = Math.max(0, start.value - pageSize);
  },
);
const top = ref<HTMLElement>();
async function move(step: number) {
  start.value += step * pageSize;
  expanded.value = "";
  await nextTick();
  top.value?.scrollIntoView({ block: "start" });
}
</script>
<template>
  <section ref="top" class="folder-preview">
    <article v-for="{ id, name, images, videos, group } in visible" :key="id">
      <div class="row">
        <button
          v-if="compact"
          class="expand"
          :aria-expanded="expanded === id"
          @click="expanded = expanded === id ? '' : id"
        >
          <ChevronRight />
          <span
            ><b>{{ destination(group) }}</b
            ><small
              ><template v-if="images">{{ $t("图片") }} × {{ images }}</template
              ><template v-if="images && videos"> · </template
              ><template v-if="videos"
                >{{ $t("视频") }} × {{ videos }}</template
              ></small
            ></span
          >
        </button>
        <b v-else
          >{{ name ? destination(group) : $t("独立文件") }} ·
          {{ $t("{count} 项", { count: images + videos }) }}</b
        >
        <button
          class="icon"
          :disabled="busy"
          :aria-label="$t('从列表移除')"
          @click="$emit('remove', id)"
        >
          <X />
        </button>
      </div>
      <template v-if="!compact || expanded === id">
        <div class="inline">
          <select v-model="group.mode" :aria-label="$t('分组方式')">
            <option value="">{{ $t("不分组") }}</option>
            <option value="new">{{ $t("新建作品集") }}</option>
            <option v-for="a in albums" :key="a.id" :value="'existing:' + a.id">
              {{ collectionLabel(a)
              }}{{
                a.recipients
                  ? $t(" · 已共享给 {count} 人", { count: a.recipients })
                  : ""
              }}
            </option>
          </select>
          <CreatorField
            v-if="group.mode === 'new'"
            compact
            v-model="group.creator"
            :options="creators"
          />
          <input
            v-if="group.mode === 'new'"
            :aria-label="$t('作品集名称')"
            v-model="group.title"
            :placeholder="$t('作品集名称')"
          />
        </div>
      </template>
    </article>
    <div v-if="folders.length > pageSize" class="row pager">
      <Button :disabled="!start" @click="move(-1)">{{ $t("上一页") }}</Button>
      <small
        >{{ start + 1 }}–{{ start + visible.length }} /
        {{ folders.length }}</small
      >
      <Button :disabled="start + pageSize >= folders.length" @click="move(1)">{{
        $t("下一页")
      }}</Button>
    </div>
    <small v-if="folders.length > 1">{{
      $t("同一批次内，创作者和名称都相同的新作品集会合并。")
    }}</small>
  </section>
</template>
<style scoped>
.folder-preview,
article {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
}
.expand {
  display: flex;
  align-items: center;
  gap: 8px;
}

.expand svg {
  color: var(--accent);
  flex: none;
}
article {
  padding: 8px 0;
  border-top: 1px solid var(--line);
}
.expand {
  text-align: left;
  flex: 1;
  min-width: 0;
  padding: 4px 0;
  min-height: 44px;
}
.expand span {
  display: grid;
  min-width: 0;
  gap: 3px;
}
article b {
  min-width: 0;
  font-weight: 550;
  overflow-wrap: anywhere;
}
.expand[aria-expanded="true"] svg {
  transform: rotate(90deg);
}
.expand:hover b {
  color: var(--accent);
}
.icon {
  flex: none;
  min-width: 44px;
  min-height: 44px;
}
select {
  max-width: 100%;
}
.pager {
  padding: 4px 0;
}
@media (max-width: 870px) {
  .inline {
    flex-wrap: wrap;
  }
}
</style>
