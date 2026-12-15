<script setup lang="ts">
import { processingSummary } from "../../shared/processing";
import { locale } from "../../locale";
import {
  listImports,
  commitImport,
  abortImport,
  uploadAsset,
  type PendingBatch,
} from "@yochacha/api-client";

import {
  listJobs,
  type Job,
  type CoverStatus,
  retryJob,
  discardUnpublished,
  pauseJob,
  retryCovers,
  authorizeBatch,
  type Status,
} from "@yochacha/api-client";
import { onMounted, ref, watch } from "vue";
import { Button, Modal, Meter, RefreshCw, Trash2 } from "@yochacha/ui";
import { bytes } from "../../shared/format";
import { useAction } from "../../shared/useAction";
const props = defineProps<{ status: Status; pulse: number }>();
const emit = defineEmits<{ close: []; refresh: [] }>();
const { busy, run, error } = useAction();
const text = {
  pending: "排队中",
  running: "处理中…",
  waiting: "等待授权",

  failed: "未完成",
  done: "已完成",
};
const covers = ref<CoverStatus>();
const jobs = ref<Job[]>([]),
  open = ref<PendingBatch[]>([]);
const confirming = ref("");
const notices = ref(0);
const total = ref(0);
const offset = ref(0);
const onlyNotices = ref(false);
const pageSize = 500;
async function load(
  start = offset.value,
  filtered = onlyNotices.value,
): Promise<void> {
  const response = await listJobs({
    query: { offset: start, notices: filtered },
  });
  if (!response.items.length && (start || filtered)) {
    return load(0, filtered && response.notices > 0);
  }
  onlyNotices.value = filtered;
  notices.value = response.notices;
  total.value = filtered ? response.notices : response.total;
  offset.value = start;
  jobs.value = response.items;
  covers.value = response.covers;
  open.value = (await listImports()).items;
}
function showPage(start: number, filtered = onlyNotices.value) {
  void run(() => load(start, filtered));
}
onMounted(() => run(load));
let refreshPending = false;
watch(
  () => props.pulse,
  () => {
    if (busy.value) refreshPending = true;
    else void run(load);
  },
);
watch(busy, (active) => {
  if (!active && refreshPending) {
    refreshPending = false;
    if (!error.value) void run(load);
  }
});
function resume(
  batch: string,
  asset: { id: string; name: string },
  event: Event,
) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  void run(async () => {
    if (file.name !== asset.name) throw Error("请重新选择同名的原文件");
    await uploadAsset({ batch, asset: asset.id, body: file });
    await load();
  });
}
function update(action: () => Promise<unknown>) {
  void run(async () => {
    await action();
    await load();
    emit("refresh");
  });
}
</script>
<template>
  <Modal :open="true" :title="$t('处理任务')" wide @update:open="emit('close')">
    <div class="stack">
      <p v-if="error" class="error" role="alert">{{ $t(error) }}</p>
      <div class="row">
        <small
          >{{ $t("授权有效期") }} {{ status.hours }}
          {{ $t("小时，锁库将暂停处理。") }}</small
        ><Button variant="ghost" @click="run(load)"
          ><RefreshCw />{{ $t("刷新") }}</Button
        >
      </div>
      <div v-for="b in open" :key="b.id" class="stack">
        <div class="row">
          {{ $t("未提交的导入 ·") }} {{ b.count }} {{ $t("项")
          }}<Button
            variant="danger"
            :disabled="busy"
            @click="update(() => abortImport({ batch: b.id }))"
            ><Trash2 />{{ $t("放弃该批次") }}</Button
          >
        </div>
        <small>{{ processingSummary(b.processing) }}</small>
        <p v-if="b.recipients" class="notice">
          {{ $t("已共享给") }} {{ b.recipients }}
          {{ $t("人。接收者也可下载自动保留的原文件。") }}
        </p>
        <label v-for="m in b.missing" :key="m.id" class="field"
          >{{ $t("重新选择") }} {{ m.name
          }}<input
            type="file"
            :disabled="busy"
            @change="resume(b.id, m, $event)"
        /></label>
        <Button
          v-if="!b.missing.length"
          :disabled="busy"
          @click="update(() => commitImport({ batch: b.id }))"
          >{{ $t("完成这批导入") }}</Button
        >
      </div>
      <article
        v-if="covers && (covers.pending || covers.failed || jobs.length)"
        class="job"
      >
        <div class="row">
          <strong>{{ $t("文件校验与预览") }}</strong>
          <small>{{
            covers.pending
              ? $t("评估中 · 剩余 ") + covers.pending + $t(" 项")
              : covers.failed
                ? $t("部分未完成")
                : $t("已完成")
          }}</small>
        </div>
        <small v-if="covers.pending">{{
          $t("优先处理新导入的作品。锁定后等待授权，下次解锁时继续。")
        }}</small>
        <div v-if="covers.failed" class="row">
          <small
            >{{ covers.failed }} {{ $t("项未完成，请检查文件后重试") }}</small
          ><Button :disabled="busy" @click="update(() => retryCovers())">{{
            $t("重试")
          }}</Button>
        </div>
      </article>
      <p
        v-if="
          !jobs.length && !open.length && !covers?.pending && !covers?.failed
        "
      >
        {{ $t("暂时没有任务") }}
      </p>
      <div v-if="notices" class="row">
        <strong class="notice">{{ $t("处理提示") }} · {{ notices }}</strong>
        <Button
          variant="ghost"
          :aria-pressed="onlyNotices"
          :disabled="busy"
          @click="showPage(0, !onlyNotices)"
          >{{ onlyNotices ? $t("全部") : $t("仅看提示") }}</Button
        >
      </div>
      <div v-if="total > pageSize" class="row">
        <Button
          :disabled="busy || offset === 0"
          @click="showPage(offset - pageSize)"
          >{{ $t("上一页") }}</Button
        >
        <small>{{ offset + 1 }}–{{ offset + jobs.length }} / {{ total }}</small>
        <Button
          :disabled="busy || offset + jobs.length >= total"
          @click="showPage(offset + pageSize)"
          >{{ $t("下一页") }}</Button
        >
      </div>
      <article v-for="j in jobs" :key="j.id" class="job">
        <div class="row">
          <strong>{{ j.title }}</strong><small>{{ $t(text[j.state]) }}</small>
        </div>
        <Meter
          v-if="j.state === 'running'"
          :value="j.progress"
          :label="j.progress + '%'"
        />
        <small
          >{{ $t("原始") }} {{ bytes(j.original) }} {{ $t("· 当前媒体合计") }}
          {{ bytes(j.total) }}</small
        >
        <small v-if="j.mime">{{ j.mime.split("/")[1]?.toUpperCase() }}</small>
        <p v-if="j.notice" class="notice">{{ $t(j.notice) }}</p>
        <template v-if="['running', 'pending'].includes(j.state)">
          <small
            >{{ $t("授权至") }}
            {{ new Date(j.expires * 1000).toLocaleString(locale) }}</small
          >
          <Button
            :disabled="busy"
            @click="update(() => pauseJob({ asset: j.id }))"
            >{{ $t("暂停处理") }}</Button
          >
        </template>
        <p v-if="j.error">{{ $t(j.error) }}</p>
        <Button
          v-if="
            j.state === 'waiting' ||
            (j.state === 'failed' && j.expires <= Date.now() / 1000)
          "
          :disabled="busy"
          @click="update(() => authorizeBatch({ batch: j.batch }))"
          >{{ $t("重新授权此批次") }}</Button
        >
        <Button
          v-else-if="j.state === 'failed'"
          :disabled="busy"
          @click="update(() => retryJob({ asset: j.id }))"
          >{{ $t("重试") }}</Button
        >
        <template v-if="j.state === 'failed' || j.state === 'waiting'">
          <Button
            v-if="confirming !== j.id"
            variant="ghost"
            :disabled="busy"
            @click="confirming = j.id"
            ><Trash2 />{{ $t("放弃此文件") }}</Button
          >
          <div v-else class="stack">
            <small class="notice">{{
              $t("将永久删除此项未发布的文件。此操作无法撤销。")
            }}</small>
            <div class="row">
              <Button :disabled="busy" @click="confirming = ''">{{
                $t("取消")
              }}</Button>
              <Button
                variant="danger"
                :disabled="busy"
                @click="update(() => discardUnpublished({ asset: j.id }))"
                >{{ $t("确认放弃") }}</Button
              >
            </div>
          </div>
        </template>
      </article>
    </div>
  </Modal>
</template>
<style scoped>
.notice {
  color: #f2c98d;
  font-size: 13px;
}
</style>
