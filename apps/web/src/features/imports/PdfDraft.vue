<script setup lang="ts">
import { computed, ref } from "vue";
import { ChevronRight, SelectField } from "@yochacha/ui";
import type { Summary } from "@yochacha/api-client";
import CategoryField from "../../shared/CategoryField.vue";
import { collectionLabel, bytes } from "../../shared/format";
import { translate as t } from "../../locale";
import type { FolderRow } from "./folders";
import { work, suggestions, type Work, type Volume } from "./pdfDraft";
import PdfCover from "./PdfCover.vue";
const props = defineProps<{ folders: FolderRow[]; albums: Summary[] }>();
const rows = defineModel<Work[]>({ required: true });
const emit = defineEmits<{ remove: [Volume] }>();
const opened = ref(new Set<string>());
function toggle(id: string, event: Event) {
  if ((event.currentTarget as HTMLDetailsElement).open) opened.value.add(id);
  else opened.value.delete(id);
}
const possible = computed(() => suggestions(rows.value));
const count = computed(() =>
  rows.value.reduce((n, row) => n + row.items.length, 0),
);
function join(list: Work[]) {
  const row = work(
    list.flatMap((r) => r.items),
    list[0]!.items[0]!.prefix,
    "new",
  );
  row.merged = row.edited = true;
  const at = rows.value.indexOf(list[0]!);
  const updated = rows.value.filter((w) => !list.includes(w));
  updated.splice(at, 0, row);
  rows.value = updated;
}
function split(row: Work) {
  rows.value.splice(
    rows.value.indexOf(row),
    1,
    ...row.items.map((v) => ({ ...work([v], v.title), edited: true })),
  );
}
function move(row: Work, i: number, by: number) {
  row.items.splice(i + by, 0, ...row.items.splice(i, 1));
  row.manual = true;
  row.edited = true;
}
function cover(w: Work) {
  return w.items.find((v) => v.id === w.cover) ?? w.items[0]!;
}
function destination(w: Work) {
  return (
    props.albums.find((a) => w.mode === "existing:" + a.id)?.title ??
    props.folders.find((f) => w.mode === "folder:" + f.id)?.group.title
  );
}
const ungrouped = "none";
const modeOptions = computed(() => [
  { value: ungrouped, label: t("不分组") },
  { value: "new", label: t("新建作品集") },
  ...props.folders.map((f) => ({
    value: "folder:" + f.id,
    label: t("跟随文件夹") + " · " + (f.name || f.group.title),
  })),
  ...props.albums.map((a) => ({
    value: "existing:" + a.id,
    label:
      collectionLabel(a) + (a.recipients ? " · " + t("已共享") : ""),
  })),
]);
function setMode(row: Work, mode: string) {
  row.mode = mode === ungrouped ? "" : mode;
  row.edited = true;
}
</script>
<template>
  <section class="draft">
    <div class="headline">
      <strong>{{ $t("整理预览") }}</strong><small
        >{{ $t("{count} 部作品", { count: rows.length }) }} ·
        {{ count }} PDF</small
      >
    </div>
    <div class="proposal" v-for="list in possible" :key="list[0]!.id">
      <span
        >{{ list[0]!.items[0]!.prefix }} · {{ list.length }} PDF<br /><small>{{
          $t("仅前缀相同，暂时分开")
        }}</small></span
      >
      <button @click="join(list)">{{ $t("合为作品集") }}</button>
    </div>
    <details
      v-for="w in rows"
      :key="w.id"
      @toggle="toggle(w.id, $event)"
      @input="w.edited = true"
      @change="w.edited = true"
    >
      <summary>
        <PdfCover
          :class="{ stacked: w.items.length > 1 }"
          :key="cover(w).id"
          :item="cover(w)"
        />
        <div>
          <strong dir="auto">{{
            w.items.length === 1 ? w.items[0]!.title : w.title
          }}</strong>
          <small
            >{{
              destination(w) ??
              (w.mode === "new" ? $t("新建作品集") : $t("独立文件"))
            }}
            ·
            {{
              w.items.length > 1
                ? $t("{count} 册", { count: w.items.length })
                : "PDF"
            }}
            <template v-if="w.items.length === 1">
              · {{ bytes(cover(w).entry.file.size) }}
              <template v-if="cover(w).pages">
                · {{ cover(w).pages }} {{ $t("页") }}</template
              ></template
            >
            <span v-if="cover(w).problem">
              · {{ $t(cover(w).problem) }}</span
            ></small
          >
        </div>
        <button v-if="w.merged" @click.prevent="split(w)">
          {{ $t("撤销") }}
        </button>
        <ChevronRight />
      </summary>
      <div v-if="opened.has(w.id)" class="detail">
        <div class="line">
          <SelectField
            :label="$t('分组方式')"
            :options="modeOptions"
            :model-value="w.mode || ungrouped"
            @update:model-value="(mode) => setMode(w, mode)"
          />
          <button v-if="w.items.length > 1" @click="split(w)">
            {{ $t("拆为单件") }}
          </button>
        </div>
        <div v-if="w.mode === 'new'" class="line">
          <input
            v-model="w.title"
            :aria-label="$t('作品集名称')"
          /><CategoryField v-model="w.category" />
        </div>
        <div class="unit" v-for="(v, i) in w.items" :key="v.id">
          <small dir="auto"
            >{{ v.entry.file.name }}
            <span v-if="v.problem" role="alert">
              · {{ $t(v.problem) }}</span
            ></small
          >
          <div class="line">
            <PdfCover v-if="v.id !== cover(w).id" :item="v" />
            <input v-model="v.title" :aria-label="$t('名称')" />
            <CategoryField v-model="v.category" :inherit="!!w.mode" />
          </div>
          <div class="line">
            <input
              type="number"
              min="1"
              max="9999"
              v-model="v.year"
              :aria-label="$t('年份')"
              :placeholder="$t('年份')"
            />
            <input
              type="number"
              min="1"
              v-model="v.edition"
              :aria-label="$t('卷号或期号')"
              :placeholder="$t('卷号或期号')"
            />
            <input
              v-model="v.author"
              :aria-label="$t('单件署名（可选）')"
              :placeholder="$t('单件署名（可选）')"
            />
          </div>
          <div class="line">
            <button
              v-if="v.suggestion && v.suggestion !== v.author"
              @click="
                v.author = v.suggestion;
                w.edited = true;
              "
            >
              {{ $t("采纳署名") }} · {{ v.suggestion }}
            </button>
            <template v-if="w.items.length > 1">
              <button
                v-if="w.mode === 'new'"
                :aria-pressed="w.cover === v.id"
                @click="
                  w.cover = v.id;
                  w.edited = true;
                "
              >
                {{ $t("封面") }}
              </button>
              <button
                :aria-label="$t('前移一位')"
                :disabled="!i"
                @click="move(w, i, -1)"
              >
                ↑
              </button>
              <button
                :aria-label="$t('后移一位')"
                :disabled="i === w.items.length - 1"
                @click="move(w, i, 1)"
              >
                ↓
              </button>
            </template>
            <button @click="emit('remove', v)">{{ $t("移除") }}</button>
          </div>
        </div>
      </div>
    </details>
  </section>
</template>
<style scoped>
.draft {
  border: 1px solid #8883;
  border-radius: 16px;
  overflow: hidden;
}
.headline,
.proposal,
summary,
.line {
  display: flex;
  align-items: center;
  gap: 12px;
}
.headline,
.proposal,
summary {
  padding: 12px 16px;
  justify-content: space-between;
}
.proposal {
  background: #9980dd17;
}
summary {
  cursor: pointer;
  list-style: none;
}
summary::-webkit-details-marker {
  display: none;
}
.stacked {
  box-shadow:
    2px 1px 0 #282831,
    4px 2px 0 #858291,
    6px 3px 0 #383741;
  margin-right: 5px;
}
summary:hover {
  background: #8881;
}
summary > div {
  flex: 1;
  min-width: 0;
}
summary > svg {
  flex: none;
  width: 17px;
  opacity: 0.65;
}
details[open] summary > svg {
  transform: rotate(90deg);
}
small,
strong {
  display: block;
  overflow-wrap: anywhere;
}
small {
  opacity: 0.76;
  line-height: 1.6;
}
details,
.unit {
  border-top: 1px solid #8883;
}
.detail {
  padding: 0 16px 12px;
  background: #88806f06;
}
.line {
  margin: 9px 0;
  gap: 8px;
  flex-wrap: wrap;
}
.line > input,
.line > :deep(.yo-select-trigger) {
  flex: 2;
  min-width: 9em;
  width: 0;
  min-height: var(--form-control-height);
}
.line > :deep(.yo-select-trigger span) {
  overflow: hidden;
  text-overflow: ellipsis;
}
.line > input[type="number"] {
  min-width: 6em;
  flex: 1;
}
.unit {
  padding-top: 12px;
}
button:not(.yo-select-trigger) {
  border-radius: 9px;
  padding: 7px 10px;
  cursor: pointer;
  background: #8882;
  font-size: 13px;
  overflow-wrap: anywhere;
}
button[aria-pressed="true"],
.proposal button {
  background: #a489fb36;
  color: inherit;
}
button:not(.yo-select-trigger):disabled {
  opacity: 0.4;
}
</style>
