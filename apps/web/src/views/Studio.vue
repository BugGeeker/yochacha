<script setup lang="ts">
import FavoriteActions from "../shared/FavoriteActions.vue";
import FavoriteToast from "../shared/FavoriteToast.vue";
import FavoriteDialog from "../shared/FavoriteDialog.vue";
import FavoriteShelf from "../features/gallery/FavoriteShelf.vue";
import { provideFavorites } from "../shared/favorites";
import FpkIpv6Alert from "../features/account/FpkIpv6Alert.vue";
import { provideCategories } from "../shared/categories";
import CollectionDownload from "../features/collections/CollectionDownload.vue";
import { usePendingCovers } from "../composables/usePendingCovers";
import { readDrop } from "../features/imports/sources";
import { isInternalDrag } from "../shared/drag";

import { toggleAlbums } from "../features/collections/organize";
import {
  computed,
  watch,
  ref,
  defineAsyncComponent,
  shallowRef,
  provide,
} from "vue";
import { useRoute, useRouter } from "vue-router";
import { usePanels } from "../features/gallery/usePanels";
import { links } from "../features/gallery/navigation";
import Navigation from "../features/gallery/Navigation.vue";
import Toolbar from "../features/gallery/Toolbar.vue";
import ReadingWidthPicker from "../features/gallery/ReadingWidthPicker.vue";
import { useReadingWidth } from "../features/gallery/readingWidth";
import Filters from "../features/gallery/Filters.vue";
import ProfileHeading from "../features/creators/ProfileHeading.vue";
import { useDirectoryLayout } from "../features/creators/useDirectoryLayout";
import Directory from "../features/creators/Directory.vue";
import {
  Notice,
  Button,
  CheckBoxField,
  Check,
  BackToTop,
  Plus,
  Images,
  SlidersHorizontal,
  Share2,
  List,
  LayoutGrid,
  X,
  PencilLine,
  FolderPlus,
  CloudUpload,
  RefreshCw,
} from "@yochacha/ui";
import { type Account, type Status, type Card } from "@yochacha/api-client";
import { useBackToTop } from "../composables/useBackToTop";
import { useGallery } from "../features/gallery/useGallery";
import { directOrigin } from "../features/media/variants";
import { listImageId, listImageUrl } from "../features/media/listImages";
import { ReadingImages, readingImages } from "../features/media/readingImages";
import GalleryHeading from "../features/gallery/GalleryHeading.vue";
import DeleteMediaDialog from "../features/gallery/DeleteMediaDialog.vue";
// The wall must mount in the same render as its cards before scroll restoration.
import Wall from "../features/gallery/Wall.vue";
import Reader from "../features/reader/Reader.vue";
const ImportPanel = defineAsyncComponent(
  () => import("../features/imports/ImportPanel.vue"),
);
const OrganizeDialog = defineAsyncComponent(
  () => import("../features/collections/OrganizeDialog.vue"),
);
const Editor = defineAsyncComponent(
  () => import("../features/collections/Editor.vue"),
);
const Security = defineAsyncComponent(
  () => import("../features/account/Security.vue"),
);
const JobPanel = defineAsyncComponent(
  () => import("../features/jobs/JobPanel.vue"),
);
const CreatorEditor = defineAsyncComponent(
  () => import("../features/creators/CreatorEditor.vue"),
);
const Viewer = defineAsyncComponent(
  () => import("../features/viewer/Viewer.vue"),
);
const props = defineProps<{ status: Status; user: Account; pulse: number }>();
const emit = defineEmits<{
  mask: [];
  leave: [boolean];
  changed: [];
  refresh: [];
}>();
const presentation = provideCategories();
const { width, desktop, selectWidth } = useReadingWidth(props.user.id);
const reader = ref<InstanceType<typeof Reader>>();
const {
  mode,
  hasShared,
  checkShared,
  moving,
  top,
  creator,
  resultCount,
  studios,
  studio,
  studioKey,
  byStudio,
  chooseStudio,
  issue,
  category,
  format,
  directory,
  visitCreator,
  matches,
  reading,
  preserveReadingPosition,
  switchView,
  cid,
  pid,
  query,
  selected,
  include,
  album,
  tags,
  cursor,
  previous,
  start,
  restoring,
  viewing,
  error,
  loading,
  displayed,
  load,
  back,
  select,
  go,
  refresh,
  navigate,
  close,
} = useGallery(props.user.id, presentation, preloadAlbum);
const {
  active: favorites,
  picked: moveSelection,
  prompt: favoritePrompt,
  notify,
} = provideFavorites(props.user.id, refresh);
watch(displayed, (items) => {
  const action = favoritePrompt.value;
  if (
    action?.mode === "choose" &&
    action.card.grant &&
    ![...items, album.value].some(
      (c) => c?.id === action.card.id && c.grant === action.card.grant,
    )
  )
    favoritePrompt.value = undefined;
  if (moveSelection.value) {
    const visible = new Set(items.map((c) => c.id));
    for (const id of moveSelection.value)
      if (!visible.has(id)) moveSelection.value.delete(id);
  }
});
watch(width, preserveReadingPosition);
function preloadAlbum(cards: Card[], anchor?: string) {
  const pool = pictures.value;
  // The wall owns both native lazy loads and grouped weak-link requests.
  // Speculative single downloads would compete with both.
  if (!pool || document.hidden || (!reading.value && directOrigin())) return;
  const start = anchor
    ? Math.max(
        0,
        cards.findIndex((c) => c.id === anchor),
      )
    : 0;
  const connection = (
    navigator as Navigator & {
      connection?: { saveData?: boolean; effectiveType?: string };
    }
  ).connection;
  const limited =
    connection?.saveData || connection?.effectiveType?.includes("2g");
  const size = limited ? 1 : reading.value ? 3 : 6;
  const pixels = reader.value?.pixels;
  const keys = cards.slice(start, start + size).flatMap((c) => {
    const id = listImageId(c, !reading.value);
    if (c.grant) return [];
    if (!id && reading.value && c.kind === "image") {
      // Start the version lookup before the first visibility update. The image
      // component shares this lookup and controls large original transfers.
      void pool.variants.load(c, new AbortController().signal).catch(() => {});
    }
    return id ? [listImageUrl(c, !reading.value, pixels)] : [];
  });
  pool.preload(keys);
}
usePendingCovers(displayed, () => {
  if (!loading.value && viewing.value == null) refresh();
});
const cards = useDirectoryLayout(props.user.id, byStudio, studios);
const route = useRoute(),
  router = useRouter(),
  progress = ref(1),
  toolbar = ref<InstanceType<typeof Toolbar>>();
const pictures = shallowRef<ReadingImages>();
provide(readingImages, pictures);
watch(
  [reading, () => route.path, () => route.query.filter],
  (_values, _, cleanup) => {
    const pool =
      mode.value !== "shared" && !favorites.value
        ? new ReadingImages()
        : undefined;
    pictures.value = pool;
    cleanup(() => pool?.clear());
  },
  { immediate: true },
);
function updateProgress(index: number, fraction: number) {
  progress.value = index;
  // 滚动时只更新背景层，翻到下一项时才更新计数。
  toolbar.value?.setProgress(fraction);
}
const {
  manage,
  openManage,
  mobile,
  toggle,
  hide,
  filters,
  toggleFilters,
  panel,
} = usePanels();
const editor = ref<Card>(),
  deleting = ref<Card>(),
  uploader = ref<InstanceType<typeof ImportPanel>>(),
  drag = ref(false);
const downloading = ref(false);
const selecting = ref(false);
const pickedAlbums = shallowRef<Card[]>([]);
const pickedIds = computed(() => new Set(pickedAlbums.value.map((c) => c.id)));
const loadedSelected = computed(
  () => displayed.value.filter((c) => pickedIds.value.has(c.id)).length,
);
function exitSelection() {
  selecting.value = false;
  pickedAlbums.value = [];
}
function clickTile(i: number) {
  const item = displayed.value[i];
  if (moveSelection.value && item) {
    const ids = moveSelection.value;
    if (ids.has(item.id)) ids.delete(item.id);
    else if (ids.size < 1000) ids.add(item.id);
    else notify("一次最多移动 1000 项", "warning");
    return;
  }
  if (selecting.value && item)
    pickedAlbums.value = toggleAlbums(pickedAlbums.value, [item]);
  else select(i);
}
function merged() {
  exitSelection();
  refresh();
  emit("refresh");
}
const showTop = useBackToTop(
  () =>
    downloading.value ||
    moving.value ||
    !!panel.value ||
    !!manage.value ||
    mobile.value ||
    drag.value ||
    viewing.value != null,
);
watch(mobile, (open) => {
  if (open) checkShared();
});
function edit(c?: Card, share = false) {
  if (!share && c?.kind === "collection") {
    if (!c.grant)
      void router.push({
        name: "collection-edit",
        params: { collectionId: c.id },
        state: { fromGallery: true },
      });
    return;
  }
  editor.value = c;
  panel.value = share ? "share" : "editor";
}
function removed() {
  deleting.value = undefined;
  refresh();
  emit("refresh");
}
function done() {
  const imported = panel.value === "import";
  panel.value = undefined;
  if (imported) emit("refresh");
  if (
    imported &&
    !studio.value &&
    !creator.value &&
    (!album.value || album.value.grant)
  )
    navigate("collections");
  else refresh();
}
function studioDone(id?: string) {
  panel.value = undefined;
  if (id && id === studio.value?.id) refresh();
  else if (id || studios.value.length > 1)
    void router.push({
      path: "/creators",
      query: id ? { studio: id } : { by: "studio" },
    });
  else navigate("creators");
}
function creatorDone(id?: string) {
  panel.value = undefined;
  if (!id) navigate("creators");
  else if (id === pid.value) refresh();
  else visitCreator(id);
}
watch([studioKey, byStudio], () => {
  if (panel.value === "studio" || panel.value === "creator")
    panel.value = undefined;
});
watch(
  () => route.path,
  () => {
    panel.value = undefined;
    deleting.value = undefined;
    exitSelection();
    progress.value = 1;
    if (filters.value) toggleFilters();
  },
);
// DataTransfer 只在 drop 事件期间可读，等待导入面板加载后再交付文件。
let pendingDrop: { entries: FileSystemEntry[]; files: File[] } | undefined;
watch(panel, (value) => {
  if (value !== "import") pendingDrop = undefined;
});
watch(uploader, (instance) => {
  if (!instance || !pendingDrop) return;
  instance.accept(pendingDrop.entries, pendingDrop.files);
  pendingDrop = undefined;
});
function drop(e: DragEvent) {
  drag.value = false;
  const dt = e.dataTransfer;
  if (
    isInternalDrag(dt) ||
    !dt?.files.length ||
    downloading.value ||
    panel.value ||
    manage.value ||
    viewing.value != null
  )
    return;
  panel.value = "import";
  pendingDrop = readDrop(dt);
}
watch([() => props.pulse, () => props.status.videoPosition], refresh);
</script>
<template>
  <div
    class="studio"
    @dragover.prevent="
      drag =
        !isInternalDrag($event.dataTransfer) &&
        !downloading &&
        !panel &&
        !!$event.dataTransfer?.types.includes('Files')
    "
    @dragleave.self="drag = false"
    @drop.prevent="drop"
    @keydown.esc="hide"
  >
    <a href="#content" class="skip">{{ $t("跳到画廊") }}</a>
    <Transition name="veil"
      ><button
        v-if="mobile"
        class="veil"
        :aria-label="$t('关闭导航')"
        @click="hide"
    /></Transition>
    <Navigation
      v-model:selected="selected"
      :mobile="mobile"
      :mode="mode"
      :has-shared="hasShared"
      :tags="tags"
      :album="album"
      :status="status"
      :user="user"
      @hide="hide"
      @navigate="navigate"
      @manage="openManage"
      @leave="emit('leave', $event)"
    />
    <main id="content" tabindex="-1">
      <Toolbar
        ref="toolbar"
        v-model:query="query"
        :cid="cid"
        :pid="pid"
        :by-studio="byStudio"
        :in-studio="!!studio"
        :reading="reading"
        :count="album?.count ?? displayed.length"
        :mode="mode"
        :directory="directory"
        :progress="progress"
        @back="back"
        @toggle="toggle"
        @mask="emit('mask')"
        @upload="panel = 'import'"
      >
        <template #reading-tools>
          <ReadingWidthPicker
            v-if="desktop && reading"
            :key="route.path"
            :model-value="width"
            @update:model-value="selectWidth"
          />
        </template>
      </Toolbar>
      <div
        class="space"
        :style="{
          '--reading-width': desktop && reading ? width + 'px' : undefined,
        }"
      >
        <FpkIpv6Alert
          class="network-notice"
          v-if="route.name === 'collections'"
          :status="status"
        />
        <FavoriteShelf v-if="favorites" :items="displayed" />
        <GalleryHeading
          v-else-if="album || mode === 'assets'"
          :album="album"
          :reading="reading"
          @switch="switchView"
        >
          <template v-if="album && !album.grant">
            <Button @click="edit(album)"><PencilLine />{{ $t("编辑") }}</Button>
            <Button @click="edit(album, true)"
              ><Share2 />{{ $t("共享") }}</Button
            >
          </template>
          <button
            v-else-if="album"
            class="icon"
            :aria-label="$t('刷新')"
            @click="refresh"
          >
            <RefreshCw />
          </button>
          <Button v-else :aria-expanded="filters" @click="toggleFilters"
            ><SlidersHorizontal />{{ $t("筛选") }}
            {{ selected.length || "" }}</Button
          >
          <CollectionDownload
            v-if="album"
            :key="album.id"
            v-model:open="downloading"
            :id="album.id"
            :grant="album.grant"
            :disabled="!album.count"
          />
          <FavoriteActions v-if="album" :card="album" />
        </GalleryHeading>
        <ProfileHeading
          v-else-if="creator || (studio && !pid)"
          :entry="(creator || studio)!"
          :studio="!creator"
          @edit="panel = creator ? 'creator' : 'studio'"
        />
        <div
          v-else
          class="row heading"
          :class="{ 'directory-heading': directory }"
        >
          <h1 class="truncate">
            {{
              byStudio
                ? $t("厂牌")
                : $t(links.find((l) => l.key === mode)?.title)
            }}<small v-if="directory && matches.length">{{
              matches.length
            }}</small>
          </h1>
          <Button
            v-if="directory"
            @click="panel = byStudio ? 'studio' : 'creator'"
            ><Plus />{{ byStudio ? $t("新建厂牌") : $t("新建创作者") }}</Button
          >
          <button
            v-else-if="mode === 'shared'"
            class="icon"
            :aria-label="$t('刷新')"
            @click="refresh"
          >
            <RefreshCw />
          </button>
          <div v-else class="inline tool-strip">
            <Button
              v-if="!selecting"
              variant="ghost"
              :aria-label="$t('选择作品集')"
              @click="selecting = true"
              ><Check /><span class="desktop">{{ $t("选择") }}</span></Button
            >
            <Button
              v-if="!selecting"
              variant="ghost"
              :aria-label="$t('新建作品集')"
              @click="edit()"
              ><Plus /><span class="desktop">{{
                $t("新建作品集")
              }}</span></Button
            >
            <Button :aria-expanded="filters" @click="toggleFilters"
              ><SlidersHorizontal />{{ $t("筛选") }}
              {{ selected.length || "" }}</Button
            >
          </div>
        </div>
        <div
          v-if="!cid && (directory || creator || studio || studioKey)"
          class="studio-bar"
        >
          <div
            v-if="directory && !studio && (studios.length || byStudio)"
            class="segments inline"
          >
            <button :aria-pressed="!byStudio" @click="navigate('creators')">
              {{ $t("创作者") }}
            </button>
            <button
              :aria-pressed="byStudio"
              @click="router.push('/creators?by=studio')"
            >
              {{ $t("按厂牌") }}
            </button>
          </div>
          <template v-else-if="studio && !pid">
            <RouterLink class="desktop" to="/creators?by=studio">{{
              $t("全部厂牌")
            }}</RouterLink>
            <div class="segments inline">
              <button
                :aria-pressed="directory"
                @click="
                  router.push({
                    path: '/creators',
                    query: { studio: studio.id },
                  })
                "
              >
                {{ $t("创作者") }}
              </button>
              <button
                :aria-pressed="!directory"
                @click="
                  router.push({ path: '/', query: { studio: studio.id } })
                "
              >
                {{ $t("全部作品集") }}
              </button>
            </div>
          </template>
          <div v-else-if="!directory" class="inline profile-results">
            <h2 v-if="creator">
              {{ $t("作品集")
              }}<small v-if="resultCount != null">{{ resultCount }}</small>
            </h2>
            <Button
              v-if="studioKey"
              class="scope"
              :aria-label="
                $t('清除筛选') + ' · ' + (studio?.name ?? $t('未指定厂牌'))
              "
              :title="studio?.name ?? $t('未指定厂牌')"
              @click="chooseStudio('')"
              ><span class="truncate">{{
                studio?.name ?? $t("未指定厂牌")
              }}</span>
              <X
            /></Button>
          </div>
          <div v-if="directory" class="segments inline layout">
            <button
              :aria-label="$t('紧凑列表')"
              :title="$t('紧凑列表')"
              :aria-pressed="!cards"
              @click="cards = false"
            >
              <List />
            </button>
            <button
              :aria-label="$t('背景卡片')"
              :title="$t('背景卡片')"
              :aria-pressed="cards"
              @click="cards = true"
            >
              <LayoutGrid />
            </button>
          </div>
          <div
            v-else-if="creator || studio"
            class="inline profile-tools tool-strip"
          >
            <Button
              v-if="!selecting"
              variant="ghost"
              :aria-label="$t('选择作品集')"
              @click="selecting = true"
              ><Check /><span class="desktop">{{ $t("选择") }}</span></Button
            >
            <Button
              v-if="!selecting"
              variant="ghost"
              :aria-label="$t('新建作品集')"
              @click="edit()"
              ><Plus /><span class="desktop">{{
                $t("新建作品集")
              }}</span></Button
            >
            <Button :aria-expanded="filters" @click="toggleFilters"
              ><SlidersHorizontal />{{ $t("筛选") }}
              {{ selected.length || "" }}</Button
            >
          </div>
        </div>
        <Filters
          v-if="
            !favorites &&
            (filters ||
              selected.length ||
              include ||
              category ||
              format ||
              issue) &&
            !cid &&
            !directory &&
            mode !== 'shared'
          "
          :tags="tags"
          :mode="mode"
          v-model:selected="selected"
          v-model:include="include"
          v-model:issue="issue"
          v-model:category="category"
          v-model:format="format"
          :studios="studios"
          :studio-key="studioKey"
          @studio="chooseStudio"
        />
        <div
          v-if="
            !favorites &&
            !cid &&
            !directory &&
            mode !== 'shared' &&
            presentation(category) === 'comic'
          "
          class="inline"
        >
          <Button
            v-for="link in [
              { path: '/', label: '按作品' },
              { path: '/media', label: '按分卷' },
            ]"
            :key="link.path"
            :variant="route.path === link.path ? 'primary' : 'ghost'"
            @click="
              router.push({
                path: link.path,
                query: { filter: route.query.filter, view: 'grid' },
              })
            "
            >{{ $t(link.label) }}</Button
          >
        </div>
        <div v-if="selecting" class="merge-bar row">
          <CheckBoxField
            :label="$t('全选已加载')"
            :disabled="!displayed.length"
            :model-value="
              !!displayed.length && loadedSelected === displayed.length
            "
            :indeterminate="
              !!loadedSelected && loadedSelected < displayed.length
            "
            @update:model-value="
              pickedAlbums = toggleAlbums(pickedAlbums, displayed)
            "
          />
          <div class="inline">
            <span aria-live="polite">{{
              $t("已选 {count} 项", { count: pickedAlbums.length })
            }}</span>
            <Button
              variant="primary"
              :disabled="pickedAlbums.length < 2"
              @click="panel = 'merge'"
              >{{ $t("合并作品集") }}</Button
            >
            <Button variant="ghost" @click="exitSelection">{{
              $t("取消")
            }}</Button>
          </div>
        </div>
        <Notice v-if="error" tone="error"
          >{{ $t(error) }}
          <template #action
            ><Button @click="refresh">{{ $t("重试") }}</Button></template
          >
        </Notice>
        <Directory
          v-if="directory && matches.length"
          :cards="cards"
          :matches="matches"
          :studio="studio?.id"
          :by-studio="byStudio"
        />
        <Reader
          v-else-if="reading && displayed.length"
          ref="reader"
          :items="displayed"
          :more="!!cursor && !loading && viewing == null"
          :previous="!!previous && !loading && viewing == null"
          :start="start"
          @previous="load('previous')"
          :album="album"
          :covered="downloading || viewing != null || !!panel || !!manage"
          @top="top"
          @progress="updateProgress"
          @select="select"
          @load="load('next')"
        />
        <Wall
          :presentation="presentation(album?.category ?? category) ?? undefined"
          v-else-if="displayed.length"
          :items="displayed"
          :more="!loading && viewing == null && !!cursor"
          :collection="!!album"
          :restoring="restoring"
          :previous="!!previous && !loading && viewing == null"
          @previous="load('previous')"
          :picked="moveSelection ?? (selecting ? pickedIds : undefined)"
          :deletable="mode === 'assets'"
          @select="clickTile"
          @edit="edit"
          @delete="deleting = $event"
          @load="load('next')"
        />
        <div class="empty stack" v-else-if="!loading && !error">
          <div class="sheets">
            <span /><span /><span><Images /></span>
          </div>
          <template v-if="favorites"
            ><h2>
              {{
                $t(
                  query || route.query.kind || route.query.source
                    ? "没有符合条件的作品"
                    : "还没有收藏",
                )
              }}
            </h2>
            <p>
              {{ $t("在作品的「更多操作」中选择「喜欢」或「加入收藏夹」。") }}
            </p></template
          >
          <template v-else-if="album"
            ><h2>{{ $t("作品集暂时为空") }}</h2>
            <p v-if="!album.grant">
              {{ $t("从全部媒体中选择作品，或在导入时加入本集。") }}
            </p></template
          >
          <template v-else-if="mode === 'shared'"
            ><h2>{{ $t("暂无共享作品集") }}</h2>
            <p>{{ $t("其他成员与你共享的作品集将显示在这里。") }}</p></template
          >
          <template
            v-else-if="query || selected.length || category || format || issue"
            ><h2>{{ $t("没有符合条件的作品") }}</h2>
            <Button
              @click="
                query = '';
                selected = [];
                issue = '';
                category = '';
                format = '';
              "
              >{{ $t("清除筛选") }}</Button
            ></template
          >
          <template v-else-if="studioKey || byStudio">
            <h2>{{ $t("没有符合条件的作品") }}</h2>
            <Button
              v-if="studio && directory"
              @click="router.push({ path: '/', query: { studio: studio.id } })"
              >{{ $t("全部作品集") }}</Button
            >
            <Button v-else @click="edit()">{{ $t("新建作品集") }}</Button>
          </template>
          <template v-else-if="directory">
            <h2>{{ $t("按创作者整理作品") }}</h2>
            <p>{{ $t("新建创作者，或在导入和编辑作品集时填写名字。") }}</p>
          </template>
          <template v-else-if="creator">
            <h2>{{ $t("还没有收录作品") }}</h2>
            <p>{{ $t("为这位创作者建立第一期作品集。") }}</p>
            <Button variant="primary" @click="edit()"
              ><Plus />{{ $t("新建作品集") }}</Button
            >
          </template>
          <template v-else
            ><h2>{{ $t("开始你的私人收藏") }}</h2>
            <p>{{ $t("拖入图片、视频或文件夹，整理成第一组作品。") }}</p>
            <div class="inline">
              <Button @click="panel = 'import'"
                ><CloudUpload />{{ $t("导入作品") }}</Button
              ><Button @click="edit()"
                ><FolderPlus />{{ $t("新建作品集") }}</Button
              >
            </div></template
          >
        </div>
        <p v-if="loading" role="status">{{ $t("正在载入…") }}</p>
      </div>
    </main>
    <BackToTop :visible="showTop" @activate="top" />
    <div v-if="drag" class="drag" @dragleave="drag = false">
      <h2>{{ $t("松开以预览导入") }}</h2>
    </div>
    <OrganizeDialog
      v-if="panel === 'merge'"
      :albums="pickedAlbums"
      @close="panel = undefined"
      @selection="pickedAlbums = $event"
      @uncertain="merged"
      @done="merged"
    />
    <ImportPanel
      v-if="panel === 'import'"
      ref="uploader"
      :creator="creator?.name"
      :studio="studio?.name"
      :collection="album && !album.grant ? album.id : undefined"
      @close="panel = undefined"
      @success="done"
    />
    <CreatorEditor
      v-if="panel === 'studio'"
      studio
      :creator="studio"
      @close="panel = undefined"
      @done="studioDone"
    />
    <CreatorEditor
      v-if="panel === 'creator'"
      :creator="creator"
      @close="panel = undefined"
      @done="creatorDone"
    />
    <Security
      v-if="manage === 'security'"
      :encrypted="!!status.encrypted"
      :username="user.username"
      @close="close"
      @changed="emit('changed')"
    />
    <JobPanel
      v-else-if="manage === 'jobs'"
      :status="status"
      :pulse="pulse"
      @close="close"
      @refresh="emit('refresh')"
    />
    <Editor
      v-if="panel === 'editor' || panel === 'share'"
      :card="editor"
      :creator="creator?.name"
      :studio="studio?.name"
      :studios="studios"
      :share="panel === 'share'"
      @close="panel = undefined"
      @saved="done"
    />
    <DeleteMediaDialog
      v-if="deleting"
      :card="deleting"
      @close="deleting = undefined"
      @stale="refresh()"
      @deleted="removed"
    />
    <FavoriteDialog v-if="favoritePrompt" />
    <Teleport to="#app-notices"
      ><FavoriteToast v-if="viewing == null"
    /></Teleport>
    <Viewer
      :user="props.user.id"
      v-if="viewing != null"
      :items="displayed"
      :index="viewing"
      :start="start"
      :total="album?.count"
      @go="go"
      @close="close"
    />
  </div>
</template>

<style scoped>
.network-notice {
  margin-bottom: 20px;
}
.merge-bar {
  position: sticky;
  top: 65px;
  z-index: 2;
  padding: 8px 12px;
  border-radius: 14px;
  border: 1px solid var(--line);
  margin: 0 0 20px;
  background: var(--surface-dialog);
  box-shadow: var(--glass-shadow);
  gap: 6px 12px;
  flex-wrap: wrap;
}
.merge-bar .inline {
  margin-left: auto;
  gap: 8px;
  flex-wrap: wrap;
}
.merge-bar .inline span {
  font-size: 13px;
  color: var(--muted);
}
@media (max-width: 600px) {
  .merge-bar .btn {
    padding-inline: 10px;
  }
  .merge-bar {
    top: 62px;
  }
  .merge-bar .inline {
    gap: 5px;
  }
}

.directory-heading {
  margin-bottom: 16px;
}
.studio-bar {
  margin: 0 0 16px;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
}
.studio-bar a {
  align-content: center;
  min-height: 36px;
  color: var(--muted);
  font-size: 13px;
  text-decoration: none;
}
.studio-bar a:hover {
  color: var(--accent);
}
.segments {
  position: relative;
  isolation: isolate;
  gap: 0;
  padding: 0 3px;
}
.segments button {
  min-width: 36px;
  min-height: 36px;
  padding: 0 12px;
  font-size: 13px;
  font-weight: 500;
  color: var(--muted);
  border-radius: var(--radius-pill);
  white-space: nowrap;
}
.segments button:is(:hover, [aria-pressed="true"]) {
  color: var(--fg);
}
.layout,
.profile-tools {
  margin-left: auto;
  flex: none;
}
.layout button {
  padding: 0;
  display: grid;
  place-items: center;
}
.layout svg {
  width: 16px;
  height: 16px;
}
.profile-results {
  flex: 1 1 140px;
  gap: 12px;
}
.studio-bar h2 {
  flex: none;
  font-size: 18px;
}
.heading small,
.studio-bar small {
  font-size: 14px;
  font-weight: 400;
  color: var(--muted);
  margin-left: 8px;
  font-variant-numeric: tabular-nums;
}
/* Keep the painted surface compact even when the touch target is taller. */
.segments button,
.studio-bar .btn,
.directory-heading .btn {
  position: relative;
  isolation: isolate;
}
.studio-bar .btn,
.directory-heading .btn {
  min-height: 36px;
  gap: 5px;
  padding-inline: 10px;
  font-size: 13px;
  background: transparent;
  border: 0;
}
.segments::before,
.segments button::before,
.studio-bar .btn::before,
.directory-heading .btn::before {
  content: "";
  position: absolute;
  z-index: -1;
  inset: 0;
  margin-block: auto;
  height: 32px;
  border-radius: 8px;
}
.segments::before {
  height: 36px;
  background: var(--glass);
  box-shadow: inset 0 0 0 1px var(--glass-edge);
  border-radius: var(--radius-pill);
}
.segments button::before {
  height: 30px;
  border-radius: var(--radius-pill);
}
.segments button[aria-pressed="true"]::before {
  background: var(--surface-selected);
}
.directory-heading .btn::before {
  background: var(--surface-hover);
  box-shadow: inset 0 0 0 1px var(--line);
  border-radius: var(--radius-control);
}
.studio-bar .scope {
  min-width: 0;
  max-width: 340px;
  flex-shrink: 1;
  padding-inline: 9px;
  color: #cdceff;
  gap: 4px;
}
.studio-bar .scope::before {
  height: 28px;
  background: #27283c;
}
.studio-bar .scope:not(:disabled):hover::before,
.directory-heading .btn:not(:disabled):hover::before {
  background: #303138;
}
.studio-bar .btn :deep(svg),
.directory-heading .btn :deep(svg) {
  width: 15px;
  height: 15px;
}
.studio-bar .scope :deep(svg) {
  width: 13px;
  height: 13px;
}
@media (max-width: 870px), (pointer: coarse) {
  .studio-bar .btn,
  .directory-heading .btn,
  .segments button,
  .studio-bar a {
    min-width: 44px;
    min-height: 44px;
  }
}
@media (max-width: 640px) {
  .studio-bar,
  .directory-heading {
    gap: 8px;
    margin-bottom: 10px;
  }
  .studio-bar .segments:not(.layout) button {
    padding: 0 10px;
  }
  .studio-bar h2 {
    font-size: 16px;
  }
  .studio-bar .btn {
    padding-inline: 9px;
  }
  .profile-tools {
    gap: 4px;
  }
  .profile-results {
    gap: 8px;
  }
  .studio-bar .scope {
    padding-inline: 8px;
    min-width: 64px;
  }
}
@media (max-width: 359px) {
  .studio-bar .segments:not(.layout) button {
    padding-inline: 7px;
    font-size: 13px;
  }
}
</style>
