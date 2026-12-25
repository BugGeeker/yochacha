<script setup lang="ts">
import { computed, onMounted, onUnmounted, shallowRef } from "vue";
import {
  abortImport,
  cancelFnosImport,
  confirmDiscard,
  discardUnpublished,
  previewDiscard,
  type DiscardPlan,
} from "@yochacha/api-client";
import { ConfirmDialog, FileIcon, HardDrive, Layers } from "@yochacha/ui";
import { translate } from "../../locale";
import { useAction } from "../../shared/useAction";

import type { DiscardTarget } from "./useDiscardReview";

const props = defineProps<{ target: DiscardTarget }>();
const emit = defineEmits<{ close: [refresh: boolean] }>();
// Keep the reviewed IDs independent of the live list and its pagination.
const target = props.target;
const plan = shallowRef<DiscardPlan>();
const controller = new AbortController();
const { busy, error, run } = useAction();
const reviewing = computed(() => "all" in target && !plan.value);
const submitting = computed(() => busy.value && !reviewing.value);
const title = computed(() => {
  if (target.kind === "cancel") return translate("取消导入");
  if (target.kind === "upload") return translate("放弃该批次");
  if (target.kind === "file") return translate("放弃此文件");
  return "all" in target && target.all
    ? translate("停止并放弃全部未完成任务")
    : translate("放弃异常任务");
});
const label = computed(() => {
  if (target.kind === "cancel") return translate("取消导入");
  if (target.kind === "upload") return translate("放弃该批次");
  if ("all" in target && target.all) return translate("停止并删除");
  return translate("永久删除");
});
const batch = target.kind === "fnos" ? "fnos:" + target.id : target.id;
onMounted(() => {
  if (!("all" in target)) return;
  void run(async () => {
    const preview = await previewDiscard(
      { batch, query: { all: target.all } },
      controller.signal,
    );
    if (!preview.assets.length || preview.all !== target.all)
      throw Error("任务范围已变更，请重新确认");
    plan.value = preview;
  });
});
onUnmounted(() => controller.abort());
function close() {
  if (!submitting.value) emit("close", !!error.value);
}
function confirm() {
  if (reviewing.value || error.value) return;
  void run(async () => {
    if (target.kind === "cancel") await cancelFnosImport({ id: target.id });
    else if (target.kind === "upload") await abortImport({ batch });
    else if (target.kind === "file")
      await discardUnpublished({ asset: target.id });
    else if (plan.value) await confirmDiscard({ batch, body: plan.value });
    if (!controller.signal.aborted) emit("close", true);
  });
}
</script>

<template>
  <ConfirmDialog
    :title="title"
    :busy="submitting"
    :disabled="reviewing"
    :error="error ? $t(error) : undefined"
    :icon="
      target.kind === 'file'
        ? FileIcon
        : target.kind === 'fnos' || target.kind === 'cancel'
          ? HardDrive
          : Layers
    "
    :subject="
      target.kind === 'upload'
        ? $t('第 {number} 批', { number: target.index + 1 })
        : target.name
    "
    :detail="
      target.kind === 'upload'
        ? $t('{count} 项', { count: target.count })
        : plan && !error
          ? $t('涉及 {count} 项', { count: plan.assets.length })
          : undefined
    "
    :cancel-label="
      $t(error ? '返回并刷新' : target.kind === 'cancel' ? '返回' : '取消')
    "
    :confirm-label="error ? undefined : label"
    :trash="target.kind !== 'cancel'"
    @cancel="close"
    @confirm="confirm"
  >
    <template v-if="!error">
      <p v-if="reviewing" role="status">{{ $t("加载中…") }}</p>
      <p v-else-if="target.kind === 'cancel'">
        {{
          $t(
            "将清理未提交的临时文件。已提交的文件会继续处理，NAS 原件不受影响。",
          )
        }}
      </p>
      <p v-else-if="target.kind === 'upload'">
        {{
          $t(
            "将删除这批导入和已上传的临时文件。本地原件会保留。此操作无法撤销。",
          )
        }}
      </p>
      <p v-else-if="target.kind === 'file'">
        {{ $t("将永久删除此项未发布的文件。此操作无法撤销。") }}
      </p>
      <p v-else-if="plan" aria-live="polite">
        {{
          $t(
            plan.all
              ? "将停止未完成的任务，并永久删除对应的未发布文件。"
              : "仅删除失败或等待授权的未发布文件，其他任务不受影响。",
          )
        }}
        {{
          $t(
            target.kind === "fnos"
              ? "NAS 原件和已完成的作品会保留。此操作无法撤销。"
              : "已完成的文件会保留。此操作无法撤销。",
          )
        }}
      </p>
    </template>
  </ConfirmDialog>
</template>
