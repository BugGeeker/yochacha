<script setup lang="ts">
import { computed, ref } from "vue";
import { Button, CloudUpload, FolderOpen, Meter, Modal } from "@yochacha/ui";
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
const files = ref<HTMLInputElement>(),
  directory = ref<HTMLInputElement>();
const {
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
} = useImport(props.creator, props.collection, props.studio);
const shared = computed(() => {
  const targets = new Set(folders.value.map(({ group }) => group.mode));
  return albums.value.filter(
    (a) => a.recipients && targets.has("existing:" + a.id),
  );
});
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
      <div class="stack" :class="{ drop: !entries.length }" v-if="!request">
        <CloudUpload v-if="!entries.length" />
        <h3 v-if="!entries.length">{{ $t("将图片、视频或文件夹拖到这里") }}</h3>
        <div class="inline">
          <Button @click="files?.click()" :disabled="busy">{{
            $t("选择文件")
          }}</Button><Button @click="directory?.click()" :disabled="busy"
            ><FolderOpen />{{ $t("选择文件夹") }}</Button
          >
        </div>
        <input
          ref="files"
          type="file"
          multiple
          hidden
          accept="image/*,video/*,.mkv"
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
      <small v-if="skipped">{{
        $t("已跳过 {count} 个不支持的文件。", { count: skipped })
      }}</small>
      <template v-if="entries.length && !request">
        <ProcessingOptions
          v-if="ready"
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
      <small v-if="entries.length && !request">{{
        $t(
          "提交后记住设置。仅保留处理后的文件，无法安全转换时保留原文件并提示。请自行备份原件。",
        )
      }}</small>
      <Button v-if="!ready && error" @click="load">{{ $t("重试") }}</Button>
      <p role="alert" class="error" v-if="error">
        {{ $t(error, { name: invalidFile }) }}
      </p>
      <footer>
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
            :disabled="busy || !entries.length || !ready || invalidWidth"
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
