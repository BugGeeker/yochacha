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
import CollectionToolbar from "../features/collections/CollectionToolbar.vue";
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
  Notice,
  Button,
  TextField,
  TagField,
  ArrowLeft,
  LockKeyhole,
  Images,
  Trash2,
  Check,
  ConfirmDialog,
  ChevronRight,
  RefreshCw,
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
const panel = ref<
  | "upload"
  | "save"
  | "remove"
  | "dissolve"
  | "undo"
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
  selected.value.size
    ? items.value.filter((c) => selected.value.has(c.id))
    : [],
);
const count = computed(() => selected.value.size);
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
    e.defaultPrevented ||
    blocked.value ||
    (e.target instanceof Element &&
      e.target.closest(
        '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]',
      )) ||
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
function requestUndo() {
  if (dirty.value) panel.value = stale.value ? "reload" : "undo";
}
function undo() {
  closePanel();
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
function confirmPanel() {
  switch (panel.value) {
    case "beforeMove":
      return beginMove();
    case "save":
      return commit(true);
    case "remove":
      remove();
      return closePanel();
    case "dissolve":
      return destroy();
    case "reload":
      return reload();
    case "undo":
      return undo();
    case "leave":
      return closePanel(true);
  }
}
const dissolveRevision = ref<number>();
const changedSinceReview = computed(
  () =>
    panel.value === "dissolve" &&
    (stale.value || detail.value?.revision !== dissolveRevision.value),
);
function reviewDissolve() {
  if (!detail.value || dirty.value || locked.value) return;
  error.value = "";
  dissolveRevision.value = detail.value.revision;
  panel.value = "dissolve";
}
async function destroy() {
  if (changedSinceReview.value || !detail.value) return;
  if (await dissolve()) {
    closePanel();
    void router.replace("/");
  }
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
      <Notice tone="error">
        {{ partial ? $t("部分更改已保存，剩余更改仍在本页。") + " " : ""
        }}{{ $t(cause) }}
      </Notice>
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
              @click="reviewDissolve"
            >
              <Trash2 />{{ $t("解散作品集") }}
            </button>
          </fieldset>
        </div>
      </aside>
      <section class="arrange" :aria-label="$t('作品管理')" ref="grid">
        <div class="tools">
          <CollectionToolbar
            :id="id"
            :total="items.length"
            :chosen="chosen"
            :all="all"
            :disabled="locked || !!dragging"
            v-model:order-mode="orderMode"
            v-model:downloading="downloading"
            v-model:picking="picking"
            @upload="upload"
            @toggle-all="toggleAll"
            @clear="clear"
            @step="step"
            @cover="pick"
            @move="beginMove"
            @remove="panel = 'remove'"
          />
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
            <button @click="requestUndo" :disabled="busy || !dirty">
              {{ $t("撤销更改") }}
            </button>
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
          <Button @click="removed ? requestUndo() : upload()">{{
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
    <ConfirmDialog
      v-else-if="panel && panel !== 'move'"
      :icon="Images"
      :subject="detail?.title"
      :disabled="changedSinceReview"
      :error="
        changedSinceReview
          ? $t('作品集已在其他页面修改，请重新加载。')
          : panel === 'dissolve' && error
            ? $t(error)
            : undefined
      "
      :busy="busy"
      :neutral="
        panel === 'remove' || panel === 'save' || panel === 'beforeMove'
      "
      :trash="panel === 'dissolve'"
      :confirm-label="
        {
          beforeMove: $t('保存并继续'),
          save: $t('保存并上传'),
          remove: $t('确认移出'),
          dissolve: $t(
            detail?.items.length ? '解散并删除独有媒体' : '解散作品集',
          ),
          reload: $t('放弃并重新加载'),
          leave: $t('放弃更改'),
          undo: $t('放弃更改'),
        }[panel]
      "
      :title="
        {
          beforeMove: $t('保存并继续'),
          save: $t('保存后上传'),
          remove: $t('从作品集移出'),
          dissolve: $t('解散作品集'),
          undo: $t('撤销更改'),
          leave: $t('放弃未保存的更改？'),
          reload: $t('重新加载作品集'),
        }[panel]
      "
      @cancel="closePanel()"
      @confirm="confirmPanel"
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
        <p v-else-if="panel === 'dissolve' && !detail?.items.length">
          {{ $t("此作品集为空。解散后将停止共享，此操作无法撤销。") }}
        </p>
        <p v-else-if="panel === 'dissolve'">
          {{
            $t(
              "解散后将停止共享。仅属于此作品集的照片、视频和 PDF 将从图库中永久删除，其他作品集中的媒体会保留。此操作无法撤销。",
            )
          }}
        </p>
        <p v-else>{{ $t("本页尚未保存的资料、封面和作品变更将丢失。") }}</p>
      </div>
    </ConfirmDialog>
  </div>
</template>
<style scoped src="./collection-edit.css"></style>
