<script setup lang="ts">
import CategoryField from "../../shared/CategoryField.vue";
import { computed, ref, nextTick, watch } from "vue";
import { Button, CreatorField, ChevronRight, X } from "@yochacha/ui";
import type { Creator, Summary, Studio } from "@yochacha/api-client";
import { directoryKey } from "../../shared/studio";
import CreditsField from "../creators/CreditsField.vue";
import { groupKey, groupCredits } from "./folders";
import { collectionLabel, issueLabel } from "../../shared/format";
import { translate as t } from "../../locale";
import type { FolderRow, Destination } from "./folders";
const props = defineProps<{
  folders: FolderRow[];
  albums: Summary[];
  creators: Creator[];
  busy: boolean;
  studios: Studio[];
  studio?: string;
}>();
defineEmits<{ remove: [id: string]; assign: [name: string] }>();
const recognize = defineModel<boolean>("recognize", { required: true });
const showStudios = ref(!!props.studio);
const batchName = ref(props.studio ?? "");
const groups = computed(() => {
  const counts = new Map<string, number>();
  for (const { group } of props.folders) {
    if (group.mode !== "new") continue;
    const key = groupKey(group);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
});
const existing = computed(() => {
  const keys = new Set<string>();
  for (const a of props.albums) {
    const label = directoryKey(a.studio ?? "");
    const names = a.creatorNames ?? (a.author ? [a.author] : []);
    keys.add(JSON.stringify([label, names.map(directoryKey), a.title]));
    if (label && a.issue) keys.add(JSON.stringify([label, a.issue]));
  }
  return keys;
});
function duplicate(g: Destination) {
  const label = directoryKey(g.studio);
  return (
    existing.value.has(
      JSON.stringify([
        label,
        groupCredits(g).map(directoryKey),
        g.title.trim(),
      ]),
    ) ||
    !!(
      label &&
      g.issue &&
      existing.value.has(JSON.stringify([label, Number(g.issue)]))
    )
  );
}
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
    return [
      g.studio,
      groupCredits(g).join("、"),
      g.issue ? issueLabel(g.issue) : "",
      g.title || t("请填写作品集名称"),
    ]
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
    <template v-if="groups.size">
      <button
        class="studio-options inline"
        :aria-expanded="showStudios"
        @click="showStudios = !showStudios"
      >
        <ChevronRight />{{ $t("厂牌与期号")
        }}<small v-if="recognize">{{ $t("按目录识别") }}</small>
      </button>
      <template v-if="showStudios">
        <label class="inline"
          ><input type="checkbox" v-model="recognize" />{{
            $t("按目录识别厂牌 / 创作者 / 作品集和期号")
          }}</label
        >
        <div class="inline">
          <CreatorField compact studio v-model="batchName" :options="studios" />
          <Button @click="$emit('assign', batchName)">{{
            $t("应用到所有新作品集")
          }}</Button>
        </div>
      </template>
    </template>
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
          >{{ name || group.mode ? destination(group) : $t("独立文件") }} ·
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
        <small
          v-if="name && (showStudios || (groups.get(groupKey(group)) ?? 0) > 1)"
          class="source"
          >{{ name }}</small
        >
        <div
          class="inline"
          :class="{
            collaboration: group.mode === 'new' && group.others?.length,
          }"
        >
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
          <CreditsField
            v-if="group.mode === 'new'"
            compact
            :model-value="[group.creator, ...(group.others ?? [])]"
            @update:model-value="
              (names) => {
                group.creator = names[0] ?? '';
                group.others = names.slice(1);
              }
            "
            :options="creators"
          />
          <input
            v-if="group.mode === 'new'"
            :aria-label="$t('作品集名称')"
            v-model="group.title"
            :placeholder="$t('作品集名称')"
          />
        </div>
        <CategoryField v-if="group.mode === 'new'" v-model="group.category" />
        <div class="inline" v-if="showStudios && group.mode === 'new'">
          <CreatorField
            compact
            studio
            :options="studios"
            v-model="group.studio"
          />
          <input
            type="text"
            inputmode="numeric"
            :aria-label="$t('期号')"
            :placeholder="$t('期号（可选）')"
            v-model.trim="group.issue"
          />
        </div>
      </template>
      <template v-if="group.mode === 'new'">
        <small v-if="(groups.get(groupKey(group)) ?? 0) > 1" class="notice">{{
          $t("将合并 {count} 个目录", {
            count: groups.get(groupKey(group)) ?? 0,
          })
        }}</small>
        <small v-if="duplicate(group)" class="notice">{{
          $t("已有同名或同厂牌同号作品集，可选择追加。")
        }}</small>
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
      $t(
        "本批将新建 {count} 个作品集。同厂牌、创作者、标题和期号的目录会合并。",
        { count: groups.size },
      )
    }}</small>
  </section>
</template>
<style scoped>
.studio-options {
  color: var(--muted);
  font-size: 13px;
  min-height: 36px;
}
.studio-options[aria-expanded="true"] svg {
  transform: rotate(90deg);
}
.source,
.notice {
  overflow-wrap: anywhere;
}
.notice {
  color: var(--accent);
}
article .inline.collaboration {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
}
.collaboration .credits-field {
  grid-row: 2;
}
.folder-preview .inline > input:not([type="checkbox"]) {
  min-width: 0;
}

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
