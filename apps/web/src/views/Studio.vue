<script setup lang="ts">
import CollectionDownload from "../features/collections/CollectionDownload.vue";
import { usePendingCovers } from "../composables/usePendingCovers";
import { readDrop } from "../features/imports/sources";

import { watch, ref, defineAsyncComponent, shallowRef, provide } from "vue";
import { useRoute, useRouter } from "vue-router";
import { usePanels } from "../features/gallery/usePanels";
import { links } from "../features/gallery/navigation";
import Navigation from "../features/gallery/Navigation.vue";
import Toolbar from "../features/gallery/Toolbar.vue";
import Filters from "../features/gallery/Filters.vue";
import Directory from "../features/creators/Directory.vue";
import {
  Button,
  BackToTop,
  Plus,
  Images,
  SlidersHorizontal,
  Share2,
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
// The wall must mount in the same render as its cards before scroll restoration.
import Wall from "../features/gallery/Wall.vue";
import Reader from "../features/reader/Reader.vue";
const ImportPanel = defineAsyncComponent(
  () => import("../features/imports/ImportPanel.vue"),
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
const {
  mode,
  hasShared,
  checkShared,
  moving,
  top,
  creator,
  studios,
  studio,
  studioKey,
  byStudio,
  chooseStudio,
  issue,
  directory,
  visitCreator,
  matches,
  reading,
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
} = useGallery(props.user.id, preloadAlbum);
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
  const keys = cards.slice(start, start + size).flatMap((c) => {
    const id = listImageId(c, !reading.value);
    if (c.grant) return [];
    if (!id && reading.value && c.kind === "image") {
      // Start the version lookup while the reader is mounting. The image
      // component shares this lookup and controls large original transfers.
      void pool.variants.load(c, new AbortController().signal).catch(() => {});
    }
    return id ? [listImageUrl(c, !reading.value)] : [];
  });
  pool.preload(keys);
}
usePendingCovers(displayed, () => {
  if (!loading.value && viewing.value == null) refresh();
});
const route = useRoute(),
  router = useRouter(),
  progress = ref(1),
  toolbar = ref<InstanceType<typeof Toolbar>>();
const pictures = shallowRef<ReadingImages>();
provide(readingImages, pictures);
watch(
  [reading, () => route.path, () => route.query.filter],
  (_values, _, cleanup) => {
    const pool = mode.value !== "shared" ? new ReadingImages() : undefined;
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
  uploader = ref<InstanceType<typeof ImportPanel>>(),
  drag = ref(false);
const downloading = ref(false);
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
watch(
  () => route.path,
  () => {
    panel.value = undefined;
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
        !downloading && !panel && !!$event.dataTransfer?.types.includes('Files')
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
      />
      <div class="space">
        <GalleryHeading
          v-if="album || mode === 'assets'"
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
        </GalleryHeading>
        <div v-else class="row heading">
          <h1 class="truncate">
            {{
              creator?.name ??
              studio?.name ??
              (byStudio
                ? $t("厂牌")
                : $t(links.find((l) => l.key === mode)?.title))
            }}
          </h1>
          <div class="inline">
            <template v-if="directory">
              <Button v-if="studio" variant="ghost" @click="panel = 'studio'">{{
                $t("编辑厂牌")
              }}</Button>
              <Button v-else-if="byStudio" @click="panel = 'studio'"
                ><Plus />{{ $t("新建厂牌") }}</Button
              >
              <Button v-else @click="panel = 'creator'"
                ><Plus />{{ $t("新建创作者") }}</Button
              >
            </template>
            <template v-else-if="!cid && mode !== 'shared'">
              <Button
                v-if="creator"
                variant="ghost"
                @click="panel = 'creator'"
                >{{ $t("编辑") }}</Button
              >
              <Button
                v-if="mode === 'collections' || creator"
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
            </template>
            <button
              v-else
              class="icon"
              :aria-label="$t('刷新')"
              @click="refresh"
            >
              <RefreshCw />
            </button>
          </div>
        </div>
        <div
          v-if="directory && !studio && (studios.length || byStudio)"
          class="studio-bar"
        >
          <div class="switch inline">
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
        </div>
        <div v-else-if="studio && !pid" class="studio-bar">
          <RouterLink to="/creators?by=studio">{{ $t("全部厂牌") }}</RouterLink>
          <div class="switch inline">
            <button
              :aria-pressed="directory"
              @click="
                router.push({ path: '/creators', query: { studio: studio.id } })
              "
            >
              {{ $t("创作者") }}
            </button>
            <button
              :aria-pressed="!directory"
              @click="router.push({ path: '/', query: { studio: studio.id } })"
            >
              {{ $t("全部作品集") }}
            </button>
          </div>
        </div>
        <div v-else-if="studioKey && !directory" class="studio-bar">
          <Button @click="chooseStudio('')"
            ><span class="truncate">{{
              studio?.name ?? $t("未指定厂牌")
            }}</span>
            ×</Button
          >
        </div>
        <Filters
          v-if="
            (filters || selected.length || include || issue) &&
            !cid &&
            !directory &&
            mode !== 'shared'
          "
          :tags="tags"
          :mode="mode"
          v-model:selected="selected"
          v-model:include="include"
          v-model:issue="issue"
          :studios="studios"
          :studio-key="studioKey"
          @studio="chooseStudio"
        />
        <div v-if="error" class="row">
          <p role="alert" class="error">{{ $t(error) }}</p>
          <Button @click="refresh">{{ $t("重试") }}</Button>
        </div>
        <Directory
          v-if="directory && matches.length"
          :matches="matches"
          :studio="studio?.id"
          :by-studio="byStudio"
        />
        <Reader
          v-else-if="reading && displayed.length"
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
          v-else-if="displayed.length"
          :items="displayed"
          :more="!loading && viewing == null && !!cursor"
          :collection="!!album"
          :restoring="restoring"
          :previous="!!previous && !loading && viewing == null"
          @previous="load('previous')"
          @select="select"
          @edit="edit"
          @load="load('next')"
        />
        <div class="empty stack" v-else-if="!loading && !error">
          <div class="sheets">
            <span /><span /><span><Images /></span>
          </div>
          <template v-if="album"
            ><h2>{{ $t("作品集暂时为空") }}</h2>
            <p v-if="!album.grant">
              {{ $t("从全部媒体中选择作品，或在导入时加入本集。") }}
            </p></template
          >
          <template v-else-if="mode === 'shared'"
            ><h2>{{ $t("暂无共享作品集") }}</h2>
            <p>{{ $t("其他成员与你共享的作品集将显示在这里。") }}</p></template
          >
          <template v-else-if="query || selected.length || issue"
            ><h2>{{ $t("没有符合条件的作品") }}</h2>
            <Button
              @click="
                query = '';
                selected = [];
                issue = '';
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
    <Viewer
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
.studio-bar {
  margin: -8px 0 20px;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
}
.studio-bar a {
  color: var(--muted);
  font-size: 13px;
  text-decoration: none;
}
.studio-bar a:hover {
  color: var(--accent);
}
.studio-bar .switch button {
  min-height: 34px;
  padding: 0 14px;
  font-size: 13px;
}
.studio-bar :deep(.btn) {
  max-width: 100%;
}
</style>
