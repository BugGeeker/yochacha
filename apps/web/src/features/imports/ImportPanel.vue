<script setup lang="ts">
import { computed, ref } from "vue";
import {
  Button,
  CreatorField,
  CloudUpload,
  FolderOpen,
  Meter,
  Modal,
  X,
} from "@yochacha/ui";
import { processingSummary } from "../../shared/processing";
import ProcessingOptions from "./ProcessingOptions.vue";
import { useImport } from "./useImport";
import { collectionLabel } from "../../shared/format";
const props = defineProps<{ creator?: string; collection?: string }>();
const emit = defineEmits<{ close: []; success: [] }>();
const files = ref<HTMLInputElement>(),
  directory = ref<HTMLInputElement>();
const {
  processing,
  imageTypes,
  videoTypes,
  image,
  video,
  images,
  videos,
  ready,
  invalidWidth,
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
  done,
  skipped,
} = useImport(props.creator, props.collection);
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
      <small v-if="skipped"
        >{{ $t("已跳过") }} {{ skipped }} {{ $t("个不支持的文件。") }}</small
      >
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
        <small v-if="!collection && folders.some((f) => f.name)">{{
          $t(
            "按「创作者 / 作品集」识别文件夹，可在下方调整。本批次内创作者与名称都相同的新作品集会合并。",
          )
        }}</small>
        <div class="stack" v-for="{ name, n, group } in folders" :key="name">
          <div class="row">
            <b>{{ name || $t("独立文件") }} · {{ n }} {{ $t("项") }}</b
            ><button
              class="icon"
              :aria-label="$t('从列表移除')"
              @click="entries = entries.filter((e) => e.folder !== name)"
            >
              <X />
            </button>
          </div>
          <div class="inline">
            <select v-model="group.mode" :aria-label="$t('分组方式')">
              <option value="">{{ $t("不分组") }}</option>
              <option value="new">{{ $t("新建作品集") }}</option>
              <option
                v-for="a in albums"
                :key="a.id"
                :value="'existing:' + a.id"
              >
                {{ collectionLabel(a)
                }}{{
                  a.recipients
                    ? $t(" · 已共享给 ") + a.recipients + $t(" 人")
                    : ""
                }}
              </option>
            </select>
            <CreatorField
              v-if="group.mode === 'new'"
              compact
              v-model="group.creator"
              :options="creators"
            />
            <input
              v-if="group.mode === 'new'"
              :aria-label="$t('作品集名称')"
              v-model="group.title"
              :placeholder="$t('作品集名称')"
            />
          </div>
        </div>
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
      <p role="alert" class="error" v-if="error">{{ $t(error) }}</p>
      <footer>
        <p v-if="shared.length" class="audience">
          <template v-if="shared.length === 1"
            >{{ $t("已共享给") }} {{ shared[0]?.recipients }}
            {{ $t("人。接收者也可下载自动保留的原文件。") }}</template
          >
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
                  : $t("导入 ") + entries.length + $t(" 项")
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
select {
  max-width: 100%;
}
.icon {
  min-width: 44px;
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
