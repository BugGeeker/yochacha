<script setup lang="ts">
import { ref } from "vue";
import {
  Button,
  CreatorField,
  CloudUpload,
  FolderOpen,
  Meter,
  Modal,
  X,
} from "@yochacha/ui";
import { useImport } from "./useImport";
import { collectionLabel } from "../../shared/format";
const props = defineProps<{ creator?: string; collection?: string }>();
const emit = defineEmits<{ close: []; success: [] }>();
const files = ref<HTMLInputElement>(),
  directory = ref<HTMLInputElement>();
const {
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
      <div class="drop stack" v-if="!request">
        <CloudUpload />
        <h3>{{ $t("将图片、视频或文件夹拖到这里") }}</h3>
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
        <small>{{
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
          <p
            v-if="
              albums.some(
                (a) => a.recipients && group.mode === 'existing:' + a.id,
              )
            "
          >
            {{ $t("新内容将同步给这个作品集的所有接收者。") }}
          </p>
        </div>
      </template>
      <Meter
        v-if="request"
        :value="(100 * done) / entries.length"
        :label="done + ' / ' + entries.length + '　' + current"
      />
      <small>{{
        $t(
          "优化可能有损。图片显示版更小，或视频双版本验证通过且 AV1 更小时，将自动移除库内原件。请保留本地原件，清理后无法从库内恢复原始质量。",
        )
      }}</small>
      <p role="alert" class="error" v-if="error">{{ $t(error) }}</p>
      <footer class="row">
        <Button
          variant="ghost"
          :disabled="busy"
          @click="discard(() => emit('close'))"
          >{{ $t("取消导入") }}</Button
        >
        <Button
          variant="primary"
          :disabled="busy || !entries.length"
          @click="send(() => emit('success'))"
          >{{
            busy
              ? $t("处理中…")
              : request
                ? $t("继续导入")
                : $t("导入 ") + entries.length + $t(" 项")
          }}</Button
        >
      </footer>
    </div>
  </Modal>
</template>
