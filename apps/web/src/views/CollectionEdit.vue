<script setup lang="ts">
import OrganizeDialog from "../features/collections/OrganizeDialog.vue";
import PrivacyButton from "../shared/PrivacyButton.vue";
import CategoryField from "../shared/CategoryField.vue";
provideCategories();
import { provideCategories } from "../shared/categories";
import { issueLabel } from "../shared/format";
import { translate } from "../locale";
import CreditsField from "../features/creators/CreditsField.vue";
import StudioDetails from "../features/collections/StudioDetails.vue";
import CollectionDownload from "../features/collections/CollectionDownload.vue";
import { usePendingCovers } from "../composables/usePendingCovers";
import { readDrop } from "../features/imports/sources";
import { isInternalDrag } from "../shared/drag";

import {
  computed,
  ref,
  onMounted,
  onBeforeUnmount,
  watch,
  nextTick,
} from "vue";
import { onBeforeRouteLeave, useRoute, useRouter } from "vue-router";
import {
  Button,
  TextField,
  TagField,
  SelectField,
  CheckBoxField,
  ArrowLeft,
  ArrowLeftRight,
  ArrowUp,
  ArrowDown,
  LockKeyhole,
  Images,
  Upload,
  Trash2,
  Check,
  Modal,
  ChevronRight,
  RefreshCw,
  X,
  BackToTop,
} from "@yochacha/ui";
import { listImageUrl } from "../features/media/listImages";
import { type Account, type Card } from "@yochacha/api-client";
import { useCollectionEditor } from "../features/collections/useCollectionEditor";
import { useBackToTop } from "../composables/useBackToTop";
import { useReadingPosition } from "../composables/useReadingPosition";
import CollectionSort from "../features/collections/CollectionSort.vue";
import CollectionCoverPicker from "../features/collections/CollectionCoverPicker.vue";
import ImportPanel from "../features/imports/ImportPanel.vue";
import FavoriteDialog from "../shared/FavoriteDialog.vue";
import { provideFavorites } from "../shared/favorites";
import Viewer from "../features/viewer/Viewer.vue";
defineOptions({ inheritAttrs: false });
const props = defineProps<{ user: Account; pulse: number }>();
const { prompt: favoritePrompt } = provideFavorites(props.user.id);
const emit = defineEmits<{ mask: []; leave: [boolean]; refresh: [] }>();
const route = useRoute(),
  router = useRouter(),
  id = String(route.params.collectionId);
const {
  detail,
  items,
  draft,
  creators,
  studios,
  currentCover,
  orderMode,
  selected,
  all,
  dirty,
  removed,
  busy,
  error,
  partial,
  stale,
  dragging,
  load,
  refresh,
  clear,
  toggleAll,
  toggle,
  drop,
  step,
  reset,
  save,
  remove,
  dissolve,
} = useCollectionEditor(id);
const hasPdf = computed(() => items.value.some((item) => item.kind === "pdf"));
const sortOptions = computed(
  () =>
    [
      { value: "manual", label: translate("手动排序") },
      { value: "global", label: translate("跟随全局") },
      { value: "original", label: translate("恢复原序") },
    ] as const,
);
const panel = ref<
  | "upload"
  | "save"
  | "remove"
  | "dissolve"
  | "reload"
  | "leave"
  | "move"
  | "beforeMove"
>();
const grid = ref<HTMLElement>(),
  uploader = ref<InstanceType<typeof ImportPanel>>();
const picking = ref(false),
  expanded = ref(false),
  external = ref(false);
const downloading = ref(false);
const chosen = computed(() =>
  items.value.filter((c) => selected.value.has(c.id)),
);
const count = computed(() => selected.value.size);
const single = computed(() =>
  count.value === 1
    ? items.value.find((c) => selected.value.has(c.id))
    : undefined,
);
const viewing = computed(() =>
  route.query.media
    ? items.value.findIndex((c) => c.id === route.query.media)
    : -1,
);
const position = useReadingPosition(
  () => props.user.id + "/" + route.path,
  () => items.value.length,
);
const blocked = computed(
  () =>
    downloading.value ||
    !!panel.value ||
    viewing.value >= 0 ||
    !!dragging.value ||
    external.value,
);
const showTop = useBackToTop(() => blocked.value || position.moving.value);
const locked = computed(() => busy.value || stale.value);
const cause = computed(() =>
  stale.value ? "作品集已在其他页面修改，请重新加载。" : error.value,
);
const summary = computed(() =>
  [
    draft.title,
    draft.creators.length > 1
      ? translate("{count} 位创作者", { count: draft.creators.length })
      : draft.creators[0],
    draft.studio,
    draft.issue ? issueLabel(draft.issue) : "",
  ]
    .filter(Boolean)
    .join(" · "),
);
usePendingCovers(items, refresh);
let mounted = true;
onMounted(async () => {
  const prev = position.begin();
  await load();
  if (mounted) await position.restore(prev, () => mounted);
});
watch(
  () => props.pulse,
  () => void refresh(),
);
function back() {
  if (history.state?.fromGallery && history.state?.back) router.back();
  else void router.replace(detail.value ? "/collections/" + id : "/");
}
function preview(item?: Card) {
  if (!item || dragging.value) return;
  void router.push({
    query: { media: item.id },
    state: { preview: true, reading: history.state?.reading ?? null },
  });
}
function go(i: number) {
  const item = items.value[i];
  if (item) void router.replace({ query: { media: item.id } });
}
function closeViewer() {
  if (history.state?.preview && history.state?.back) router.back();
  else void router.replace({ query: {} });
}
let answer: ((leave: boolean) => void) | undefined;
const reloadingMove = ref(false);
onBeforeRouteLeave(() => {
  if (busy.value && !reloadingMove.value) return false;
  if (!dirty.value) return true;
  if (answer) return false;
  panel.value = "leave";
  return new Promise<boolean>((resolve) => {
    answer = resolve;
  });
});
function closePanel(leave = false) {
  panel.value = undefined;
  answer?.(leave);
  answer = undefined;
}
function unload(e: BeforeUnloadEvent) {
  if (dirty.value) {
    e.preventDefault();
    e.returnValue = true;
  }
}
function keyboard(e: KeyboardEvent) {
  if (
    blocked.value ||
    (e.target instanceof Element && e.target.closest('[role="dialog"]')) ||
    locked.value ||
    !detail.value ||
    e.target instanceof HTMLInputElement ||
    e.target instanceof HTMLSelectElement
  )
    return;
  if (e.key === "Escape") {
    picking.value = false;
    clear();
  }
  if (
    (e.metaKey || e.ctrlKey) &&
    e.key.toLowerCase() === "a" &&
    !picking.value
  ) {
    e.preventDefault();
    if (!all.value) toggleAll();
  }
}
window.addEventListener("beforeunload", unload);
window.addEventListener("keydown", keyboard);
onBeforeUnmount(() => {
  mounted = false;
  answer?.(false);
  window.removeEventListener("beforeunload", unload);
  window.removeEventListener("keydown", keyboard);
});
function pick(asset: string | null) {
  draft.cover = asset;
  picking.value = false;
  clear();
}
async function beginPick() {
  if (picking.value) {
    picking.value = false;
    return;
  }
  clear();
  picking.value = true;
  await nextTick();
  grid.value?.scrollIntoView({ block: "start" });
}
function undo() {
  if (stale.value) return reload();
  if (detail.value) reset(detail.value);
  picking.value = false;
}
async function commit(upload = false) {
  if ((await save()) && mounted) {
    picking.value = false;
    if (upload) panel.value = "upload";
    else back();
  } else panel.value = undefined;
}
const movingIds = ref<string[]>([]);
async function beginMove() {
  if (locked.value || !count.value) return;
  const ids = chosen.value.map((c) => c.id);
  if (dirty.value) {
    if (panel.value !== "beforeMove") {
      panel.value = "beforeMove";
      return;
    }
    if (!(await save()) || !mounted || panel.value !== "beforeMove") {
      closePanel();
      return;
    }
    const available = new Set(items.value.map((c) => c.id));
    selected.value = new Set(ids.filter((i) => available.has(i)));
    if (selected.value.size !== ids.length) {
      stale.value = true;
      closePanel();
      return;
    }
  }
  movingIds.value = ids;
  panel.value = "move";
}
async function moved() {
  clear();
  emit("refresh");
  // The commit has already completed. Allow opening the target during
  // this read, but never offer the old list for editing after a failed read.
  reloadingMove.value = true;
  try {
    await load();
    if (error.value) stale.value = true;
  } finally {
    reloadingMove.value = false;
  }
}
function confirmRemoval() {
  remove();
  closePanel();
}
async function destroy() {
  if (await dissolve()) void router.replace("/");
  closePanel();
}
function reload() {
  closePanel();
  picking.value = false;
  void load();
}
function upload() {
  if (locked.value || !detail.value) return;
  picking.value = false;
  panel.value = dirty.value ? "save" : "upload";
}
function uploaded() {
  closePanel();
  emit("refresh");
  void load();
}
function over(e: DragEvent) {
  if (!e.dataTransfer?.types.includes("Files")) return;
  e.preventDefault();
  if (isInternalDrag(e.dataTransfer)) return;
  if (detail.value && !locked.value && !blocked.value) external.value = true;
}
function files(e: DragEvent) {
  external.value = false;
  const dt = e.dataTransfer;
  if (
    isInternalDrag(dt) ||
    !dt?.files.length ||
    blocked.value ||
    locked.value ||
    !detail.value
  )
    return;
  const { entries: roots, files } = readDrop(dt);
  pendingDrop = () => uploader.value?.accept(roots, files);
  upload();
}
let pendingDrop: (() => void) | undefined;
watch(panel, async (next) => {
  if (next === "upload" && pendingDrop) {
    await nextTick();
    pendingDrop?.();
  }
  if (next !== "save") pendingDrop = undefined;
});
</script>
<template>
  <div class="edit-page" @dragover="over" @drop.prevent="files">
    <header class="edit-head">
      <div class="inline">
        <button class="icon" :aria-label="$t('返回')" @click="back">
          <ArrowLeft />
        </button>
        <h1>{{ $t("编辑作品集") }}</h1>
        <span class="trail truncate" v-if="detail">{{ draft.title }}</span>
      </div>
      <div class="inline buttons">
        <PrivacyButton @mask="emit('mask')" />
        <button
          class="icon lock"
          :aria-label="$t('锁定所有设备')"
          :title="$t('锁定所有设备')"
          @click="emit('leave', true)"
        >
          <LockKeyhole />
        </button>
        <Button variant="ghost" :disabled="busy" @click="back">{{
          $t("取消")
        }}</Button>
        <Button
          variant="primary"
          :loading="busy && !!detail"
          :disabled="locked || !dirty || !!dragging"
          @click="commit()"
          ><Check />{{ $t("保存") }}</Button
        >
      </div>
    </header>
    <div v-if="cause" class="problem row">
      <p role="alert" class="error">
        {{ partial ? $t("部分更改已保存，剩余更改仍在本页。") + " " : ""
        }}{{ $t(cause) }}
      </p>
      <Button :disabled="busy" @click="dirty ? (panel = 'reload') : reload()"
        ><RefreshCw />{{ $t("重新加载") }}</Button
      >
    </div>
    <main id="content" class="edit-layout" tabindex="-1" v-if="detail">
      <aside class="properties">
        <button
          class="section-toggle row"
          :aria-expanded="expanded"
          @click="expanded = !expanded"
        >
          <img
            v-if="!expanded && currentCover && listImageUrl(currentCover)"
            :src="listImageUrl(currentCover)"
            alt=""
          />
          <span>
            {{ $t("作品集资料") }}
            <small v-if="!expanded" class="truncate">{{ summary }}</small>
          </span>
          <ChevronRight />
        </button>
        <div class="fold" :class="{ collapsed: !expanded }">
          <fieldset class="fields" :disabled="locked">
            <legend>{{ $t("作品集资料") }}</legend>
            <TextField
              :class="{ wide: !hasPdf }"
              :label="$t('名称')"
              v-model="draft.title"
              required
              autocomplete="off"
            />
            <div v-if="hasPdf" class="edit-category">
              <span>{{ $t("藏品类别") }}</span>
              <CategoryField v-model="draft.category" />
            </div>
            <div class="credit-fields">
              <CreditsField
                v-model="draft.creators"
                :options="creators"
                :disabled="locked"
              />
              <TextField
                :label="$t('期号（可选）')"
                v-model="draft.issue"
                type="number"
                min="1"
                max="4294967295"
                step="1"
                inputmode="numeric"
              />
            </div>
            <StudioDetails
              v-model="draft.studio"
              :collection="id"
              :issue="draft.issue"
              :studios="studios"
              :disabled="locked"
            />
            <TagField v-model="draft.tags" v-model:pending="draft.pendingTag" />
            <CollectionCoverPicker
              :current="currentCover"
              :manual="!!draft.cover"
              :picking="picking"
              @pick="beginPick"
              @auto="pick(null)"
              @preview="preview(currentCover)"
            />
            <button
              class="disband inline"
              :disabled="dirty"
              @click="panel = 'dissolve'"
            >
              <Trash2 />{{ $t("解散作品集") }}
            </button>
          </fieldset>
        </div>
      </aside>
      <section class="arrange" :aria-label="$t('作品管理')" ref="grid">
        <div class="tools">
          <div class="row">
            <h2>
              {{ $t("作品") }} <small>{{ items.length }}</small>
            </h2>
            <div class="inline">
              <SelectField
                :label="$t('排序方式')"
                :options="sortOptions"
                v-model="orderMode"
                :disabled="locked || !items.length"
              />
              <Button :disabled="locked" @click="upload"
                ><Upload />{{ $t("上传") }}</Button
              >
            </div>
          </div>
          <div v-if="picking" class="row choose-cover">
            <span>{{ $t("点击作品设为封面") }}</span><Button
              variant="ghost"
              @click="picking = false"
              ><X />{{ $t("取消选图") }}</Button
            >
          </div>
          <div v-else-if="items.length" class="row selection">
            <div class="inline">
              <CheckBoxField
                :model-value="all"
                :indeterminate="!!count && !all"
                :disabled="locked"
                :label="$t('全选')"
                @update:model-value="toggleAll"
              />
              <button v-if="count" class="inline selected" @click="clear">
                {{ $t("已选 {count} 项", { count }) }}<X />
              </button>
              <small v-else class="instructions">{{
                $t("单击预览，拖动排序，按住 Shift 连选")
              }}</small>
            </div>
            <div v-if="count" class="inline batch">
              <button
                class="icon"
                :aria-label="$t('上移')"
                :title="$t('前移一位')"
                @click="step(-1)"
                :disabled="locked || all"
              >
                <ArrowUp />
              </button>
              <button
                class="icon"
                :aria-label="$t('下移')"
                :title="$t('后移一位')"
                @click="step(1)"
                :disabled="locked || all"
              >
                <ArrowDown />
              </button>
              <Button
                v-if="single"
                variant="ghost"
                :disabled="locked"
                @click="pick(single.id)"
                ><Images />{{ $t("设为封面") }}</Button
              >
              <Button :disabled="locked || !!dragging" @click="beginMove"
                ><ArrowLeftRight />{{ $t("移动到…") }}</Button
              >
              <CollectionDownload
                v-model:open="downloading"
                :id="id"
                :cards="chosen"
                :disabled="locked || !!dragging"
              />
              <Button
                variant="danger"
                :disabled="locked"
                @click="panel = 'remove'"
                ><Trash2 />{{ $t("移出") }}</Button
              >
            </div>
            <small v-else class="touch-tip">{{
              $t("轻点预览，长按拖动排序")
            }}</small>
          </div>
          <div v-if="dirty && !stale" class="row pending" role="status">
            <span
              >{{
                removed
                  ? $t("待移出 {count} 项", { count: removed })
                  : $t("有未保存的更改")
              }}{{
                draft.mode !== "manual" && draft.mode !== detail.orderMode
                  ? $t(" · 保存后应用排序")
                  : ""
              }}</span
            >
            <button @click="undo" :disabled="busy">{{ $t("撤销更改") }}</button>
          </div>
        </div>
        <CollectionSort
          v-if="items.length"
          :items="items"
          :disabled="locked"
          :picking="picking"
          :selected="selected"
          :cover="currentCover?.id"
          v-model:dragging="dragging"
          @drop="drop"
          @toggle="toggle"
          @preview="preview(items[$event])"
          @pick="pick"
        />
        <div v-else class="no-items stack">
          <Images />
          <h2>{{ removed ? $t("已移出全部作品") : $t("作品集暂时为空") }}</h2>
          <p>
            {{
              removed
                ? $t("保存后，仍可在「全部媒体」找到这些作品。")
                : $t("上传图片、视频，或将文件夹拖到这里。")
            }}
          </p>
          <Button @click="removed ? undo() : upload()">{{
            removed ? $t("撤销更改") : $t("上传作品")
          }}</Button>
        </div>
      </section>
    </main>
    <div v-else-if="busy" class="no-items" role="status">
      {{ $t("正在载入作品…") }}
    </div>
    <BackToTop :visible="showTop" @activate="position.top" />
    <div v-if="external" class="drag" @dragleave.self="external = false">
      <h2 style="pointer-events: none">{{ $t("松开以上传到本集") }}</h2>
    </div>
    <FavoriteDialog v-if="favoritePrompt" />
    <Viewer
      :user="props.user.id"
      v-if="viewing >= 0"
      :items="items"
      :index="viewing"
      @go="go"
      @close="closeViewer"
    />
    <OrganizeDialog
      v-if="panel === 'move'"
      :source="id"
      :asset-ids="movingIds"
      @uncertain="moved"
      @done="moved"
      @close="closePanel()"
    />
    <ImportPanel
      v-if="panel === 'upload'"
      ref="uploader"
      :collection="id"
      @close="closePanel()"
      @success="uploaded"
    />
    <Modal
      v-else-if="panel && panel !== 'move'"
      :open="true"
      :title="
        {
          beforeMove: $t('保存并继续'),
          save: $t('保存后上传'),
          remove: $t('从作品集移出'),
          dissolve: $t('解散作品集'),
          leave: $t('放弃未保存的更改？'),
          reload: $t('重新加载作品集'),
        }[panel]
      "
      @update:open="closePanel()"
    >
      <div class="stack">
        <p v-if="panel === 'beforeMove'">
          {{ $t("继续前需要保存当前更改。取消移动不会撤销已保存的更改。") }}
        </p>
        <p v-else-if="panel === 'remove'">
          {{
            $t(
              "保存后将从本集移出 {count} 项作品。作品仍在「全部媒体」中，其他作品集不受影响。",
              { count },
            )
          }}
          <template v-if="draft.cover && selected.has(draft.cover)">{{
            $t("当前手选封面将恢复为自动选择。")
          }}</template>
        </p>
        <p v-else-if="panel === 'save'">
          {{ $t("上传会直接加入作品集。请先保存当前更改。") }}
        </p>
        <p v-else-if="panel === 'dissolve'">
          {{
            $t(
              "解散后将停止共享。仅属于此作品集的照片、视频和 PDF将从图库中永久删除，其他作品集中的媒体会保留。此操作无法撤销。",
            )
          }}
        </p>
        <p v-else>{{ $t("本页尚未保存的资料、封面和作品变更将丢失。") }}</p>
        <footer class="row">
          <Button :disabled="busy" @click="closePanel()">{{
            $t("取消")
          }}</Button>
          <Button
            v-if="panel === 'beforeMove'"
            variant="primary"
            :loading="busy"
            @click="beginMove"
            >{{ $t("保存并继续") }}</Button
          >
          <Button
            v-else-if="panel === 'remove'"
            variant="danger"
            @click="confirmRemoval"
            >{{ $t("确认移出") }}</Button
          >
          <Button
            v-else-if="panel === 'save'"
            variant="primary"
            :loading="busy"
            @click="commit(true)"
            >{{ $t("保存并上传") }}</Button
          >
          <Button
            v-else-if="panel === 'dissolve'"
            variant="danger"
            :loading="busy"
            @click="destroy"
            >{{ $t("确认解散并删除独有媒体") }}</Button
          >
          <Button
            v-else-if="panel === 'reload'"
            variant="danger"
            @click="reload"
            >{{ $t("放弃并重新加载") }}</Button
          >
          <Button v-else variant="danger" @click="closePanel(true)">{{
            $t("放弃更改")
          }}</Button>
        </footer>
      </div>
    </Modal>
  </div>
</template>
<style scoped src="./collection-edit.css"></style>
