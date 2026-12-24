<script setup lang="ts">
import PdfDraft from "./PdfDraft.vue";
import { computed, ref, watch } from "vue";
import { bytes } from "../../shared/format";
import FnosFilePicker from "../../shared/fnos/FnosFilePicker.vue";
import {
  HardDrive,
  Button,
  CheckBoxField,
  CloudUpload,
  FileImage,
  FolderOpen,
  Meter,
  Modal,
} from "@yochacha/ui";
import { processingSummary } from "../../shared/processing";
import ProcessingOptions from "./ProcessingOptions.vue";
import { useImport } from "./useImport";
import FolderPreview from "./FolderPreview.vue";
const props = defineProps<{
  creator?: string;
  collection?: string;
  studio?: string;
}>();
const emit = defineEmits<{ close: []; success: [] }>();
const content = ref<HTMLElement>();
const picking = ref(false);
const files = ref<HTMLInputElement>(),
  directory = ref<HTMLInputElement>();
const {
  fnos,
  works,
  pdfFolders,
  removePdf,
  reviewing,
  confirmed,
  shared,
  keepPrivate,
  scan,
  scanning,
  selectFnos,
  cancelScan,
  processing,
  studios,
  recognize,
  assignStudio,
  imageTypes,
  videoTypes,
  image,
  video,
  images,
  videos,
  ready,
  invalidWidth,
  invalidFile,
  load,
  accept,
  entries,
  albums,
  creators,
  choose,
  drop,
  send,
  discard,
  current,
  request,
  busy,
  error,
  folders,
  toggleFolder,
  remove,
  done,
  skipped,
  unreadable,
} = useImport(props.creator, props.collection, props.studio);
const sourceSize = computed(() =>
  bytes(entries.value.reduce((sum, entry) => sum + entry.file.size, 0)),
);
watch(
  error,
  (value) => {
    if (value && content.value)
      content.value.scrollTop = content.value.scrollHeight;
  },
  { flush: "post" },
);
function close() {
  if (!busy.value && !request.value) emit("close");
}
defineExpose({ accept });
</script>
<template>
  <Modal :open="true" :title="$t('导入作品')" wide @update:open="close">
    <div
      class="import-panel"
      @dragover.prevent
      @drop.prevent.stop="$event.dataTransfer && drop($event.dataTransfer)"
    >
      <div class="stack import-content" ref="content">
        <div class="row" v-if="scanning">
          <span role="status">{{ $t("正在扫描 fnOS 文件…") }}</span>
          <Button @click="cancelScan">{{ $t("取消") }}</Button>
        </div>
        <div v-else-if="scan" class="source-info">
          <HardDrive aria-hidden="true" />
          <strong
            >{{ $t("从 fnOS 导入") }} ·
            {{ $t("{count} 项", { count: entries.length }) }}</strong
          >
          <small
            >{{
              $t("原件共 {size}。每次导入都会保存副本。", { size: sourceSize })
            }}<br />{{ $t("退出后仍会导入，请保留原件和授权。") }}</small
          >
        </div>
        <div
          class="stack"
          :class="{ drop: !entries.length }"
          v-else-if="!request"
        >
          <CloudUpload v-if="!entries.length" />
          <h3 v-if="!entries.length">
            {{ $t("将图片、视频、PDF 或文件夹拖到这里") }}
          </h3>
          <div class="inline" :class="{ sources: fnos && !entries.length }">
            <Button @click="files?.click()" :disabled="busy"
              ><FileImage v-if="fnos && !entries.length" aria-hidden="true" />{{
                $t("选择文件")
              }}</Button
            ><Button @click="directory?.click()" :disabled="busy"
              ><FolderOpen />{{ $t("选择文件夹") }}</Button
            >
            <Button
              class="nas-source"
              v-if="fnos && !entries.length"
              :disabled="busy"
              @click="picking = true"
              ><HardDrive />{{ $t("从 fnOS 导入") }}</Button
            >
          </div>
          <FnosFilePicker
            v-if="picking"
            @cancel="picking = false"
            @select="
              (items) => {
                picking = false;
                selectFnos(items);
              }
            "
          />
          <input
            ref="files"
            type="file"
            multiple
            hidden
            accept="image/*,video/*,.mkv,.pdf,application/pdf"
            @change="choose"
          />
          <input
            ref="directory"
            type="file"
            multiple
            hidden
            webkitdirectory
            @change="choose"
          />
        </div>
        <small v-if="unreadable">{{
          $t("已跳过 {count} 个无法读取的项目，请检查 fnOS 路径授权。", {
            count: unreadable,
          })
        }}</small>
        <small v-if="skipped">{{
          $t("已跳过 {count} 个不支持的文件。", { count: skipped })
        }}</small>
        <template v-if="entries.length && !request">
          <PdfDraft
            v-if="works.length"
            v-model="works"
            :albums="albums"
            :folders="folders"
            @remove="removePdf"
          />
          <ProcessingOptions
            v-if="ready && (images || videos)"
            v-model:image="image"
            v-model:video="video"
            :images="images"
            :videos="videos"
            :image-types="imageTypes"
            :video-types="videoTypes"
          />
          <p v-if="invalidWidth" role="alert" class="error">
            {{ $t("宽度需为 1 至 16384 的整数") }}
          </p>
          <FolderPreview
            :pdf-folders="pdfFolders"
            v-if="folders.length"
            :menu-boundary="content"
            :folders="folders"
            :albums="albums"
            :creators="creators"
            :studios="studios"
            :studio="studio"
            v-model:recognize="recognize"
            @assign="assignStudio"
            :busy="busy"
            @toggle-folder="toggleFolder"
            @remove="remove"
          />
        </template>
        <Meter
          v-if="request"
          :value="(100 * done) / entries.length"
          :label="done + ' / ' + entries.length + '　' + current"
        />
        <small
          v-if="
            !request &&
            !scan &&
            ((images &&
              (image.format !== 'original' ||
                image.maxWidth ||
                image.quality)) ||
              (videos && video.format !== 'original'))
          "
          >{{ $t("请备份原件。转换成功后仅保留处理后的文件。") }}</small
        >
        <Button v-if="!ready && error" @click="load">{{ $t("重试") }}</Button>
        <p role="alert" class="error" v-if="error">
          {{ $t(error, { name: invalidFile }) }}
        </p>
      </div>
      <footer v-if="entries.length || !fnos">
        <div v-if="shared.length" class="sharing">
          <p class="audience">
            <template v-if="shared.length === 1">{{
              $t("已共享给 {count} 人。接收者也可下载自动保留的原文件。", {
                count: shared[0]?.recipients ?? 0,
              })
            }}</template>
            <template v-else>{{
              $t("多个作品集已共享，接收者也可下载自动保留的原文件。")
            }}</template>
          </p>
          <div v-if="!request || (reviewing && ready)" class="inline">
            <CheckBoxField v-model="confirmed" :disabled="busy">
              {{ $t("确认加入已共享作品集") }} ·
              {{
                shared
                  .map((a) => a.title + " (" + a.recipients + ")")
                  .join("、")
              }}
            </CheckBoxField>
            <Button :disabled="busy" @click="keepPrivate">{{
              $t("仅自己可见")
            }}</Button>
          </div>
        </div>
        <div class="actions-row">
          <small v-if="entries.length && ready" class="summary">
            <span v-if="images"
              >{{ $t("{count} 张图片", { count: images }) }} ·
              {{ processingSummary({ image: processing.image }) }}</span
            >
            <span v-if="videos"
              >{{ $t("{count} 个视频", { count: videos }) }} ·
              {{ processingSummary({ video: processing.video }) }}</span
            >
          </small>
          <Button
            :aria-label="$t('取消导入')"
            :disabled="busy"
            @click="discard(() => emit('close'))"
            >{{ $t(request ? "取消导入" : "取消") }}</Button
          >
          <Button
            variant="primary"
            :disabled="
              busy ||
              !entries.length ||
              !ready ||
              invalidWidth ||
              (!!shared.length && !confirmed)
            "
            @click="send(() => emit('success'))"
            >{{
              busy
                ? $t("处理中…")
                : request
                  ? $t("继续导入")
                  : $t("导入 {count} 项", { count: entries.length })
            }}</Button
          >
        </div>
      </footer>
    </div>
  </Modal>
</template>
<style scoped>
:global(.modal.wide:has(> .import-panel)) {
  --gutter: 26px;
  display: flex;
  flex-direction: column;
  max-height: min(92dvh, calc(100dvh - 32px));
  padding: 0;
  overflow: hidden;
  width: min(100%, 680px);
}
:global(.modal:has(> .import-panel) > header) {
  margin: 0;
  padding: 18px var(--gutter) 14px;
}
:global(.modal:has(> .import-panel) > header h2) {
  font-size: 20px;
}
.import-panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.import-content {
  grid-auto-rows: max-content;
  overflow: auto;
  overscroll-behavior: contain;
  padding: 4px var(--gutter) 16px;
  gap: 20px;
}

.stack {
  grid-template-columns: minmax(0, 1fr);
}
.source-info {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 3px 12px;
  align-items: center;
  padding: 14px 16px;
  background: var(--surface-card);
  border-radius: var(--radius-card);
}
.source-info svg {
  grid-row: 1/3;
  color: var(--accent);
  width: 22px;
  height: 22px;
}
.source-info small {
  line-height: 1.6;
  color: #b1b3be;
}
.sources {
  justify-content: center;
  flex-wrap: wrap;
}
.sources :deep(.nas-source) {
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  color: var(--accent);
  border-color: color-mix(in srgb, var(--accent) 20%, transparent);
}
.sources :deep(.nas-source:hover) {
  background: color-mix(in srgb, var(--accent) 20%, transparent);
}
@media (max-width: 600px) {
  .drop .sources {
    width: 100%;
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .sources :deep(.nas-source) {
    grid-column: 1/-1;
  }
  .sources :deep(.btn) {
    padding: 6px;
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .sources :deep(svg) {
    flex: none;
  }
}
.sharing {
  max-height: 30dvh;
  overflow: auto;
  margin-bottom: 10px;
}
.audience {
  margin-bottom: 6px;
  font-size: 13px;
  color: #f2c98d;
  border-left: 2px solid #dba659;
  padding-left: 10px;
}
footer {
  flex: none;
  border-top: 1px solid var(--line);
  padding: 18px var(--gutter) max(20px, env(safe-area-inset-bottom));
}
footer .inline {
  flex-wrap: wrap;
}
.actions-row {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
}
.actions-row :deep(.btn) {
  min-height: 44px;
  padding: 0 20px;
  font-size: 14px;
}
.actions-row :deep(.primary) {
  background: #6062d5;
  border-color: #7779e1;
}
.actions-row :deep(.primary:hover:not(:disabled)) {
  background: #7578eb;
}
.inline :deep(.btn) {
  min-height: 44px;
}
.summary {
  display: grid;
  margin-right: auto;
  font-variant-numeric: tabular-nums;
}
@media (max-width: 870px) {
  .inline {
    flex-wrap: wrap;
  }
}
@media (max-width: 640px), (max-height: 480px) and (max-width: 960px) {
  :global(.positioner:has(.import-panel)) {
    padding: 0;
  }
  :global(.modal.wide:has(> .import-panel)) {
    --gutter: max(18px, env(safe-area-inset-left), env(safe-area-inset-right));
    max-height: 100dvh;
    height: 100dvh;
    border: 0;
    width: 100%;
    border-radius: 0;
  }
  :global(.modal:has(> .import-panel) > header) {
    padding: max(10px, env(safe-area-inset-top)) var(--gutter) 8px;
  }
  :global(.modal:has(> .import-panel) > header h2) {
    font-size: 18px;
  }
  .import-panel {
    flex: 1;
  }
  .import-content {
    flex: 1;
    align-content: start;
    gap: 14px;
    padding-bottom: 10px;
  }
  .source-info {
    padding: 12px;
    column-gap: 10px;
  }
  .source-info svg {
    align-self: start;
    width: 18px;
    height: 18px;
    margin-top: 2px;
  }
  .source-info small {
    text-wrap: balance;
    font-size: 12px;
  }
  footer {
    padding-block: 12px max(14px, env(safe-area-inset-bottom));
  }
  .summary {
    display: none;
  }
  .actions-row :deep(.btn) {
    flex: 1;
    padding: 0 8px;
    white-space: normal;
  }
  .actions-row :deep(.primary) {
    flex: 1.6;
  }
}
</style>
