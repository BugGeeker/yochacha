<script setup lang="ts">
import PdfDraft from "./PdfDraft.vue";
import { ref } from "vue";
import FnosFilePicker from "../../shared/fnos/FnosFilePicker.vue";
import {
  HardDrive,
  Button,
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
const picking = ref(false);
const files = ref<HTMLInputElement>(),
  directory = ref<HTMLInputElement>();
const {
  fnos,
  works,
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
  remove,
  done,
  skipped,
  unreadable,
} = useImport(props.creator, props.collection, props.studio);
function close() {
  if (!busy.value && !request.value) emit("close");
}
defineExpose({ accept });
</script>
<template>
  <Modal :open="true" :title="$t('导入作品')" wide @update:open="close">
    <div
      class="stack"
      @dragover.prevent
      @drop.prevent.stop="$event.dataTransfer && drop($event.dataTransfer)"
    >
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
        <small>{{
          $t(
            "确认后将在后台复制，保留源文件。退出登录后仍会继续，可在「处理任务」查看进度。",
          )
        }}</small>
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
          v-if="folders.length"
          :folders="folders"
          :albums="albums"
          :creators="creators"
          :studios="studios"
          :studio="studio"
          v-model:recognize="recognize"
          @assign="assignStudio"
          :busy="busy"
          @remove="remove"
        />
      </template>
      <Meter
        v-if="request"
        :value="(100 * done) / entries.length"
        :label="done + ' / ' + entries.length + '　' + current"
      />
      <small v-if="(images || videos) && !request && !scan">{{
        $t(
          "提交后记住设置。仅保留处理后的文件，无法安全转换时保留原文件并提示。请自行备份原件。",
        )
      }}</small>
      <Button v-if="!ready && error" @click="load">{{ $t("重试") }}</Button>
      <p role="alert" class="error" v-if="error">
        {{ $t(error, { name: invalidFile }) }}
      </p>
      <footer v-if="entries.length || !fnos">
        <p v-if="shared.length" class="audience">
          <template v-if="shared.length === 1">{{
            $t("已共享给 {count} 人。接收者也可下载自动保留的原文件。", {
              count: shared[0]?.recipients ?? 0,
            })
          }}</template>
          <template v-else>{{
            $t("多个作品集已共享，接收者也可下载自动保留的原文件。")
          }}</template>
        </p>
        <div
          v-if="shared.length && (!request || (reviewing && ready))"
          class="inline"
        >
          <label
            ><input type="checkbox" v-model="confirmed" :disabled="busy" />
            {{ $t("确认加入已共享作品集") }} ·
            {{
              shared.map((a) => a.title + " (" + a.recipients + ")").join("、")
            }}</label
          ><Button :disabled="busy" @click="keepPrivate">{{
            $t("仅自己可见")
          }}</Button>
        </div>
        <small v-if="entries.length && ready" class="summary">
          <span v-if="images">{{
            processingSummary({ image: processing.image })
          }}</span>
          <span v-if="videos">{{
            processingSummary({ video: processing.video })
          }}</span>
        </small>
        <div class="row">
          <Button
            variant="ghost"
            :disabled="busy"
            @click="discard(() => emit('close'))"
            >{{ $t("取消导入") }}</Button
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
.stack {
  grid-template-columns: minmax(0, 1fr);
}
.source-info {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 4px 12px;
  align-items: center;
}
.source-info svg {
  grid-row: 1/3;
  align-self: start;
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 10%, transparent);
  width: 36px;
  height: 36px;
  padding: 9px;
  border-radius: 10px;
}
.source-info small {
  line-height: 1.6;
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
.audience {
  margin-bottom: 6px;
  font-size: 13px;
  color: #f2c98d;
  border-left: 2px solid #dba659;
  padding-left: 10px;
}
footer {
  position: sticky;
  bottom: -23px;
  margin-bottom: -12px;
  background: var(--panel);
  border-top: 1px solid var(--line);
  padding: 12px 0 max(12px, env(safe-area-inset-bottom));
  z-index: 1;
}
.row :deep(.btn),
.inline :deep(.btn) {
  min-height: 44px;
}
.summary {
  display: flex;
  flex-wrap: wrap;
  gap: 0 16px;
  margin-bottom: 8px;
  overflow-wrap: anywhere;
  color: var(--accent);
}
@media (max-width: 870px) {
  footer {
    bottom: -18px;
  }
  .summary {
    font-size: 12px;
  }
  .inline {
    flex-wrap: wrap;
  }
}
</style>
