<script setup lang="ts">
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
  running: "优化中",
  waiting: "等待授权",
  cleanup: "验证完成，等待清理",
  failed: "未完成",
  done: "已完成",
};
const covers = ref<CoverStatus>();
const jobs = ref<Job[]>([]),
  open = ref<PendingBatch[]>([]);
async function load() {
  const response = await listJobs();
  jobs.value = response.items;
  covers.value = response.covers;
  open.value = (await listImports()).items;
}
onMounted(() => run(load));
watch(
  () => props.pulse,
  () => {
    void run(load);
  },
);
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
          <strong>{{ $t("封面与视频海报") }}</strong>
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
          <small>{{ covers.failed }} {{ $t("项未完成，已保留原预览") }}</small
          ><Button :disabled="busy" @click="update(() => retryCovers())">{{
            $t("重试评估")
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
        <small v-if="j.av1 || j.h264"
          >AV1 {{ j.av1 ? bytes(j.av1) : $t("待生成") }} · H.264
          {{ j.h264 ? bytes(j.h264) : $t("待生成") }}</small
        >
        <small v-if="j.reading"
          >{{ $t("阅读版") }} {{ bytes(j.reading) }}</small
        >
        <small v-if="j.display"
          >{{ $t("显示版") }} {{ bytes(j.display) }}</small
        >
        <template v-if="['running', 'pending', 'cleanup'].includes(j.state)">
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
      </article>
    </div>
  </Modal>
</template>
