<script setup lang="ts">
import {
  computed,
  nextTick,
  onMounted,
  onUnmounted,
  ref,
  shallowRef,
} from "vue";
import {
  Button,
  Modal,
  ArrowLeft,
  Check,
  Film,
  Folder,
  FolderOpen,
  FileImage,
  ChevronRight,
  HardDrive,
  RefreshCw,
} from "@yochacha/ui";
import {
  fnosList,
  fnosRoots,
  type FnosRef,
  type FnosPage,
  type FnosEntry,
} from "@yochacha/api-client";
import { bytes, message } from "../format";

const props = withDefaults(
  defineProps<{
    mode?: "file" | "directory" | "mixed";
    multiple?: boolean;
    accept?: (file: FnosEntry) => boolean;
    load?: (
      source: FnosRef | undefined,
      offset: number,
      signal: AbortSignal,
    ) => Promise<FnosPage>;
  }>(),
  { mode: "mixed", multiple: true },
);
const emit = defineEmits<{
  select: [items: FnosRef[]];
  cancel: [];
  refresh: [];
}>();
const trail = shallowRef<FnosEntry[]>([]),
  items = shallowRef<FnosEntry[]>([]);
const selected = ref(new Map<string, FnosEntry>());
const busy = ref(false),
  error = ref(""),
  total = ref(0),
  offset = ref(0);
const displayed = computed(() =>
  items.value.filter(
    (i) =>
      i.directory ||
      (props.mode !== "directory" && (!props.accept || props.accept(i))),
  ),
);
const key = (e: FnosEntry) => e.source.root + "/" + e.source.path;
const selectable = (e: FnosEntry) =>
  props.mode === "mixed" ||
  (e.directory ? props.mode === "directory" : props.mode === "file");
function toggle(e: FnosEntry) {
  if (!selectable(e)) return;
  const map = selected.value;
  if (map.delete(key(e))) return;
  if (!props.multiple) map.clear();
  map.set(key(e), e);
}

const files = ref<HTMLElement>();
const pages: number[] = [];
function up(depth: number) {
  if (depth === trail.value.length) return;
  void browse(trail.value.slice(0, depth), pages[depth] ?? 0);
}
function enter(entry: FnosEntry) {
  if (!entry.directory) return toggle(entry);
  pages[trail.value.length] = offset.value;
  void browse([...trail.value, entry]);
}
function icon(entry: FnosEntry) {
  if (entry.directory) return Folder;
  return /\.(mp4|m4v|mkv|mov|webm)$/i.test(entry.name) ? Film : FileImage;
}
let controller: AbortController | undefined;
async function browse(path: FnosEntry[], at = 0): Promise<void> {
  controller?.abort();
  controller = new AbortController();
  const signal = controller.signal;
  busy.value = true;
  error.value = "";
  items.value = [];
  trail.value = path;
  offset.value = at;
  await nextTick();
  if (signal.aborted) return;

  if (files.value) files.value.scrollTop = 0;
  const source = path.at(-1)?.source;
  try {
    const page = await (props.load
      ? props.load(source, at, signal)
      : source
        ? fnosList({ body: { source, offset: at } }, signal)
        : fnosRoots(signal));
    if (signal.aborted) return;
    if (at && !page.items.length) return browse(path);
    if (!source) {
      const allowed = new Set(page.items.map((i) => i.source.root));
      for (const [id, entry] of selected.value) {
        if (!allowed.has(entry.source.root)) selected.value.delete(id);
      }
    }
    total.value = page.total;
    items.value = page.items;
  } catch (e) {
    if (!signal.aborted) error.value = message(e);
  } finally {
    if (!signal.aborted) busy.value = false;
  }
}
function confirm() {
  emit(
    "select",
    Array.from(selected.value.values(), (e) => e.source),
  );
}
onMounted(() => browse([]));
onUnmounted(() => controller?.abort());
</script>
<template>
  <Modal
    :open="true"
    :title="$t('从 fnOS 导入')"
    wide
    @update:open="emit('cancel')"
  >
    <section class="picker">
      <div class="tools">
        <button
          v-if="trail.length"
          class="icon"
          :aria-label="$t('返回上一级')"
          @click="up(trail.length - 1)"
        >
          <ArrowLeft />
        </button>
        <nav :aria-label="$t('已授权目录')">
          <button
            :aria-label="$t('已授权目录')"
            @click="up(0)"
            :aria-current="!trail.length ? 'location' : undefined"
          >
            <HardDrive aria-hidden="true" /><span>{{ $t("已授权目录") }}</span>
          </button>
          <template v-for="(part, i) in trail.slice(-2)" :key="key(part)">
            <ChevronRight aria-hidden="true" />
            <button
              :title="part.name"
              :aria-current="part === trail.at(-1) ? 'location' : undefined"
              @click="up(Math.max(0, trail.length - 2) + i + 1)"
            >
              <span>{{ part.name }}</span>
            </button>
          </template>
        </nav>
        <button
          class="icon"
          :aria-label="$t('刷新')"
          :disabled="busy"
          @click="
            emit('refresh');
            browse(trail, offset);
          "
        >
          <RefreshCw />
        </button>
      </div>
      <div class="files" ref="files" :aria-busy="busy">
        <div v-if="busy" role="status" class="empty">{{ $t("加载中…") }}</div>
        <div v-else-if="error || !displayed.length" class="empty">
          <FolderOpen aria-hidden="true" />
          <p v-if="error" role="alert" class="error">{{ $t(error) }}</p>
          <strong v-else>{{
            $t(trail.length ? "此目录中没有可选项目" : "暂无已授权目录")
          }}</strong>
          <small v-if="error || !trail.length">{{
            $t(
              "找不到目录？请在 fnOS 应用设置中为私匣添加允许访问的路径，再刷新。若仍未生效，请联系管理员重启应用。",
            )
          }}</small>
          <Button v-if="error" @click="browse(trail, offset)">{{
            $t("重试")
          }}</Button>
        </div>
        <div
          v-for="entry in displayed"
          :key="key(entry)"
          class="entry"
          :class="{
            chosen: selected.has(key(entry)),
            directory: entry.directory,
          }"
        >
          <label v-if="selectable(entry)">
            <input
              type="checkbox"
              :aria-label="entry.name"
              :checked="selected.has(key(entry))"
              @change="toggle(entry)"
            />
            <Check aria-hidden="true" />
          </label>
          <button
            :title="entry.name"
            :aria-label="entry.name"
            :aria-pressed="
              entry.directory ? undefined : selected.has(key(entry))
            "
            @click="enter(entry)"
          >
            <component :is="icon(entry)" aria-hidden="true" /><span>{{
              entry.name
            }}</span>
            <ChevronRight v-if="entry.directory" aria-hidden="true" /><small
              v-else
              >{{ bytes(entry.size) }}</small
            >
          </button>
        </div>
      </div>
      <div
        class="row pagination"
        v-if="!busy && !error && (offset || items.length < total)"
      >
        <Button
          :disabled="!offset"
          @click="browse(trail, Math.max(0, offset - 200))"
          >{{ $t("上一页") }}</Button
        >
        <small
          >{{ offset + 1 }}–{{ offset + items.length }} / {{ total }}</small
        >
        <Button
          :disabled="offset + items.length >= total"
          @click="browse(trail, offset + 200)"
          >{{ $t("下一页") }}</Button
        >
      </div>
      <small
        class="hint"
        v-else-if="!error && displayed.length && mode !== 'file'"
        >{{
          $t(
            trail.length
              ? "点击目录名进入，勾选目录将包含子目录。"
              : "找不到目录？请在 fnOS 应用设置中添加允许访问的路径。",
          )
        }}</small
      >
      <div class="row footer">
        <div class="inline">
          <small role="status" aria-atomic="true">{{
            $t("已选 {count} 项", { count: selected.size })
          }}</small>
          <button v-if="selected.size" class="clear" @click="selected.clear()">
            {{ $t("清空") }}
          </button>
        </div>
        <div class="inline">
          <Button variant="ghost" @click="emit('cancel')">{{
            $t("取消")
          }}</Button>
          <Button
            variant="primary"
            :disabled="busy || !selected.size"
            @click="confirm"
            >{{ $t("确认选择") }}</Button
          >
        </div>
      </div>
    </section>
  </Modal>
</template>
<style scoped src="./picker.css"></style>
