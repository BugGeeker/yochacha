<script setup lang="ts">
import StudioOptions from "./StudioOptions.vue";
import CategoryField from "../../shared/CategoryField.vue";
import { computed, ref, nextTick, watch } from "vue";
import {
  Button,
  CreatorField,
  ChevronRight,
  Folder,
  PencilLine,
  SelectField,
  Trash2,
} from "@yochacha/ui";
import type { Creator, Summary, Studio } from "@yochacha/api-client";
import { directoryKey } from "../../shared/studio";
import CreditsField from "../creators/CreditsField.vue";
import { groupKey, groupCredits, folderIssue } from "./folders";
import { collectionLabel, issueLabel } from "../../shared/format";
import { translate as t } from "../../locale";
import type { FolderRow, Destination } from "./folders";
const props = defineProps<{
  folders: FolderRow[];
  pdfFolders: Set<string>;
  menuBoundary?: HTMLElement;
  albums: Summary[];
  creators: Creator[];
  busy: boolean;
  studios: Studio[];
  studio?: string;
}>();
const emit = defineEmits<{
  toggleFolder: [path: string];
  remove: [id: string];
  assign: [name: string];
}>();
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
const editing = ref("");
function expand(id: string) {
  editing.value = "";
  expanded.value = expanded.value === id ? "" : id;
}
function edit(id: string) {
  expanded.value = id;
  editing.value = editing.value === id ? "" : id;
}
const compact = computed(
  () =>
    props.folders.length > 4 ||
    props.folders.some((row) => row.children.length || row.parent || row.batch),
);
async function toggleFolder(path: string) {
  emit("toggleFolder", path);
  await nextTick();
  const index = props.folders.findIndex(
    (row) =>
      row.name === path || row.children.some((child) => child.path === path),
  );
  if (index >= 0) {
    start.value = Math.floor(index / pageSize) * pageSize;
    editing.value = "";
    expanded.value = props.folders[index]!.id;
  }
}
const visible = computed(() =>
  props.folders.slice(start.value, start.value + pageSize),
);
const targets = computed(
  () =>
    new Map(props.albums.map((a) => ["existing:" + a.id, collectionLabel(a)])),
);
const ungrouped = "none";
const modeOptions = computed(() => [
  { value: ungrouped, label: t("不分组") },
  { value: "new", label: t("新建作品集") },
  ...props.albums.map((a) => ({
    value: "existing:" + a.id,
    label:
      collectionLabel(a) +
      (a.recipients
        ? t(" · 已共享给 {count} 人", { count: a.recipients })
        : ""),
  })),
]);
function setMode(group: Destination, mode: string) {
  group.mode = mode === ungrouped ? "" : mode;
}
function destination(g: Destination) {
  if (g.mode === "new") {
    const credits = groupCredits(g).join("、");
    return [
      g.studio,
      g.title.startsWith(credits + "第") ? "" : credits,
      g.issue && folderIssue(g.title) !== g.issue ? issueLabel(g.issue) : "",
      g.title || t("请填写作品集名称"),
    ]
      .filter(Boolean)
      .join(" / ");
  }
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
  editing.value = "";
  await nextTick();
  top.value?.scrollIntoView({ block: "start" });
}
</script>
<template>
  <section ref="top" class="folder-preview">
    <StudioOptions
      v-if="groups.size && folders.length > 1"
      v-model:expanded="showStudios"
      v-model:recognize="recognize"
    >
      <div class="form-grid batch">
        <CreatorField
          :menu-boundary="menuBoundary"
          compact
          studio
          v-model="batchName"
          :options="studios"
        />
        <Button @click="$emit('assign', batchName)">{{
          $t("应用到所有新作品集")
        }}</Button>
      </div>
    </StudioOptions>
    <article
      v-for="{ id, name, images, videos, group, children, parent } in visible"
      :key="id"
    >
      <div class="row">
        <button
          v-if="compact"
          class="expand"
          :aria-expanded="expanded === id"
          @click="expand(id)"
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
        <div class="inline folder-name" v-else>
          <Folder aria-hidden="true" />
          <b>{{ name || $t("独立文件") }}</b>
          <small>{{ $t("{count} 项", { count: images + videos }) }}</small>
        </div>
        <button
          v-if="children.length || parent"
          class="inline edit"
          :aria-expanded="editing === id"
          :aria-label="$t('编辑')"
          :title="$t('编辑')"
          @click="edit(id)"
        >
          <PencilLine aria-hidden="true" />
        </button>
        <button
          class="inline remove"
          :disabled="busy"
          :aria-label="$t('从列表移除')"
          @click="$emit('remove', id)"
        >
          <Trash2 aria-hidden="true" /><template v-if="!compact">{{
            $t("移除")
          }}</template>
        </button>
      </div>
      <template v-if="!compact || expanded === id">
        <div v-if="parent" class="subfolder">
          <span>{{ name.slice(parent.name.length + 1) }}</span>
          <button type="button" :disabled="busy" @click="toggleFolder(name)">
            {{ $t("并回父目录") }}
          </button>
        </div>
        <div v-if="children.length" class="children">
          <div class="subfolder" v-for="child in children" :key="child.path">
            <span
              >{{ child.path.slice(name.length + 1) }}
              <small>{{
                $t("{count} 项", { count: child.count })
              }}</small></span
            >
            <button
              type="button"
              :disabled="busy"
              @click="toggleFolder(child.path)"
            >
              {{ $t("单独导入") }}
            </button>
          </div>
        </div>
      </template>
      <template
        v-if="
          !compact ||
          (expanded === id && (editing === id || (!parent && !children.length)))
        "
      >
        <small v-if="compact && name" class="source">{{ name }}</small>
        <div class="form-grid">
          <div class="entry">
            <span>{{ $t("分组方式") }}</span>
            <SelectField
              :label="$t('分组方式')"
              :options="modeOptions"
              :model-value="group.mode || ungrouped"
              @update:model-value="(mode) => setMode(group, mode)"
            />
          </div>
          <template v-if="group.mode === 'new'">
            <label class="entry">
              {{ $t("作品集名称") }}
              <input
                :aria-label="$t('作品集名称')"
                v-model="group.title"
                :placeholder="$t('作品集名称')"
              />
            </label>
            <div v-if="pdfFolders.has(id)" class="entry full">
              <span>{{ $t("藏品类别") }}</span>
              <CategoryField v-model="group.category" />
            </div>
            <CreditsField
              :menu-boundary="menuBoundary"
              compact
              :model-value="groupCredits(group)"
              :disabled="busy"
              @update:model-value="
                (names) => {
                  group.creator = names[0] ?? '';
                  group.others = names.slice(1);
                }
              "
              :options="creators"
            />
          </template>
        </div>
        <template v-if="group.mode === 'new'">
          <StudioOptions
            v-if="folders.length === 1"
            v-model:expanded="showStudios"
            v-model:recognize="recognize"
          />
          <div class="form-grid" v-if="showStudios">
            <div class="entry">
              <span>{{ $t("厂牌") }}</span>
              <CreatorField
                :menu-boundary="menuBoundary"
                compact
                studio
                :options="studios"
                v-model="group.studio"
              />
            </div>
            <label class="entry"
              >{{ $t("期号") }}
              <input
                type="text"
                inputmode="numeric"
                :aria-label="$t('期号')"
                :placeholder="$t('期号（可选）')"
                v-model.trim="group.issue"
              />
            </label>
          </div>
        </template>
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
    <small v-if="folders.length > 1 && groups.size" aria-live="polite">{{
      $t("本批将新建 {count} 个作品集", { count: groups.size })
    }}</small>
  </section>
</template>
<style scoped>
.children {
  margin-left: 8px;
  padding-left: 16px;
  border-left: 1px solid var(--line);
}
.subfolder {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.subfolder span {
  overflow-wrap: anywhere;
  min-width: 0;
}
.subfolder small {
  margin-left: 6px;
  white-space: nowrap;
}
.subfolder button {
  flex: none;
  color: var(--accent);
  font-size: 13px;
  min-height: 36px;
}
.subfolder button:hover {
  text-decoration: underline;
}
.edit,
.expand ~ .remove {
  color: var(--muted);
  min-height: 36px;
  min-width: 36px;
  justify-content: center;
}
.edit:hover,
.edit[aria-expanded="true"] {
  color: var(--accent);
}
.edit svg {
  height: 16px;
  width: 16px;
}
.source {
  overflow-wrap: anywhere;
}
.notice {
  color: var(--accent);
}
.form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px 20px;
  align-items: start;
}
.entry {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 7px;
  font-size: 13px;
  color: #c8c9d1;
}
.entry:only-child,
.entry.full,
.entry:has(.category-field input) {
  grid-column: 1 / -1;
}
.entry > *:not(span) {
  color: var(--fg);
}
.entry :deep(input),
.entry :deep(select),
.entry :deep(.yo-select-trigger),
.entry :deep(.category-field button:not(.yo-select-trigger)),
.batch :deep(.btn) {
  min-height: var(--form-control-height);
}
.entry > :deep(.yo-select-trigger) {
  width: 100%;
  min-width: 0;
}
.entry > :deep(.yo-select-trigger span) {
  overflow: hidden;
  text-overflow: ellipsis;
}
.entry :deep(.category-field button:not(.yo-select-trigger)) {
  min-width: var(--form-control-height);
  background: #242529;
}
.entry :deep(.category-field button:not(.yo-select-trigger):hover) {
  background: #303138;
}
.folder-name {
  font-size: 16px;
}
.folder-name svg {
  color: var(--accent);
  width: 19px;
  height: 19px;
}
.folder-name small,
.remove {
  flex: none;
}
.remove {
  gap: 5px;
  color: var(--muted);
  font-size: 13px;
  min-height: 36px;
}
.remove:hover {
  color: #ffaca9;
}
.remove svg {
  width: 15px;
  height: 15px;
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
  padding-top: 14px;
  gap: 12px;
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
.pager {
  padding: 4px 0;
}
@media (max-width: 640px) {
  .form-grid {
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
  }
  .entry {
    gap: 5px;
  }
  article {
    padding-top: 6px;
    gap: 8px;
  }
  .edit,
  .subfolder button,
  .remove {
    min-height: 44px;
  }
}
</style>
