<script setup lang="ts">
import { stageLabels } from "./stages";
import { computed, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import FnosTasks from "./FnosTasks.vue";
import { processingSummary } from "../../shared/processing";
import { locale } from "../../locale";
import {
  commitImport,
  abortImport,
  uploadAsset,
  retryJob,
  retryBatch,
  discardUnpublished,
  previewDiscard,
  confirmDiscard,
  type DiscardPlan,
  type JobOutcome,
  pauseJob,
  retryCovers,
  authorizeBatch,
  type Status,
} from "@yochacha/api-client";
import {
  Button,
  Modal,
  Meter,
  RefreshCw,
  Trash2,
  Layers,
  ChevronRight,
  ChevronLeft,
  CloudCheck,
  Inbox,
  Clock3,
  ArrowLeft,
  HardDrive,
  Folder,
  CloudUpload,
} from "@yochacha/ui";
import { bytes } from "../../shared/format";
import { useJobPages, tabs, size } from "./useJobPages";
// Wait for the independent fnOS query before showing the empty state.
const fnosActive = ref(true);
const fnosTasks = ref<InstanceType<typeof FnosTasks>>();
const props = defineProps<{ status: Status; pulse: number }>();
const emit = defineEmits<{ close: []; refresh: [] }>();
const route = useRoute();
const router = useRouter();
const fnosHistory = computed(
  () => route.query.panel === "fnos-history" && !!props.status.fnosImport,
);
const historyTasks = ref<InstanceType<typeof FnosTasks>>();
const historyEntry = ref<HTMLButtonElement>();
const historyToolbar = ref<HTMLElement>();
const historyScroll = ref<HTMLElement>();
let savedScroll = 0;
const {
  tab,
  batch,
  data,
  open,
  count,
  index,
  offset,
  filtered,
  confirming,
  scroller,
  overview,
  total,
  busy,
  run,
  error,
  navigate,
  back,
  page,
  reload,
  update,
} = useJobPages(
  props,
  () => emit("refresh"),
  route.query.panel === "fnos-history" ? "历史记录" : "当前任务",
);
function openHistory() {
  savedScroll = scroller.value?.scrollTop ?? 0;
  void router.push({
    query: { ...route.query, panel: "fnos-history" },
    state: {
      fromJobs: true,
      jobsOverlay: !!history.state?.overlay,
      reading: history.state?.reading ?? null,
    },
  });
}
function returnToHistory() {
  if (history.state?.fromJobs) router.back();
  else void router.replace({ query: { ...route.query, panel: "jobs" } });
}
function closePanel() {
  if (
    fnosHistory.value &&
    history.state?.fromJobs &&
    history.state?.jobsOverlay
  )
    router.go(-2);
  else emit("close");
}
watch(
  () => props.status.fnosImport,
  (allowed) => {
    if (!allowed && route.query.panel === "fnos-history") returnToHistory();
  },
);
watch(
  fnosHistory,
  (active) => {
    if (active) historyToolbar.value?.querySelector("button")?.focus();
    else if (tab.value !== "历史记录") navigate("历史记录");
    else {
      historyEntry.value?.focus({ preventScroll: true });
      scroller.value?.scrollTo(0, savedScroll);
    }
  },
  { flush: "post" },
);
function needsAuthorization(j: { state: string; expires: number }) {
  return (
    j.state === "waiting" ||
    (j.state === "failed" && j.expires <= Date.now() / 1000)
  );
}
const canRetryBatch = computed(
  () =>
    !!batch.value &&
    !!data.value?.failed &&
    (data.value.items[0]?.expires ?? 0) > Date.now() / 1000,
);
const discardPlan = ref<DiscardPlan>();
function reviewDiscard(all: boolean) {
  const id = batch.value?.id;
  if (!id) return;
  void run(async () => {
    confirming.value = "";
    const plan = await previewDiscard({ batch: id, query: { all } });
    if (batch.value?.id === id) {
      discardPlan.value = plan;
      confirming.value = id;
    }
  });
}
function discardConfirmed() {
  const id = batch.value?.id,
    body = discardPlan.value;
  if (!id || confirming.value !== id || !body) return;
  update(async () => {
    confirming.value = "";
    await confirmDiscard({ batch: id, body });
  });
}
const resultLabels = {
  transcoded: "转码后",
  resized: "缩放后",
  reencoded: "重编码后",
  kept: "已保留原件",
} satisfies Record<JobOutcome, string>;
const text = {
  pending: "排队中",
  running: "处理中…",
  waiting: "等待授权",
  failed: "未完成",
  done: "已完成",
};
function folderPath(path: string) {
  const end = path.lastIndexOf("/");
  return end > 0 ? path.slice(0, end) : "";
}
function startsFolder(index: number) {
  const item = data.value?.items[index];
  if (!item || tab.value !== "历史记录") return false;
  const previous = data.value?.items[index - 1];
  const folder = folderPath(item.path);
  return (
    !!folder &&
    (previous?.batch !== item.batch || folderPath(previous.path) !== folder)
  );
}
function resume(id: string, asset: { id: string; name: string }, event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  update(async () => {
    if (file.name !== asset.name) throw Error("请重新选择同名的原文件");
    await uploadAsset({ batch: id, asset: asset.id, body: file });
  });
}
</script>
<template>
  <Modal
    :open="true"
    :title="$t(fnosHistory ? 'fnOS导入记录' : '处理任务')"
    wide
    @update:open="closePanel"
  >
    <section v-if="fnosHistory" class="task-panel">
      <div ref="historyToolbar" class="row sub">
        <Button variant="ghost" @click="returnToHistory"
          ><ArrowLeft />{{ $t("返回") }}</Button
        >
        <Button
          variant="ghost"
          :disabled="historyTasks?.busy"
          :aria-label="$t('刷新')"
          @click="historyTasks?.refresh()"
          ><RefreshCw
        /></Button>
      </div>
      <div
        ref="historyScroll"
        class="task-scroll"
        :aria-busy="historyTasks?.busy"
      >
        <FnosTasks
          ref="historyTasks"
          history
          :pulse="pulse"
          @page="historyScroll?.scrollTo(0, 0)"
          @refresh="emit('refresh')"
        />
      </div>
      <footer
        v-if="historyTasks && (historyTasks.offset || historyTasks.more)"
        class="row task-pages"
      >
        <Button
          :disabled="historyTasks.busy || !historyTasks.offset"
          @click="historyTasks.page(historyTasks.offset - size)"
          ><ChevronLeft />{{ $t("上一页") }}</Button
        >
        <small aria-live="polite">{{
          $t("第 {page} 页", { page: historyTasks.offset / size + 1 })
        }}</small>
        <Button
          :disabled="historyTasks.busy || !historyTasks.more"
          @click="historyTasks.page(historyTasks.offset + size)"
          >{{ $t("下一页") }}<ChevronRight
        /></Button>
      </footer>
    </section>
    <section v-else class="task-panel">
      <div class="task-tabs">
        <button
          v-for="name in tabs"
          :key="name"
          :aria-pressed="tab === name"
          :disabled="busy"
          @click="navigate(name)"
        >
          {{ $t(name) }}<b v-if="name === '待补传' && count">{{ count }}</b>
        </button>
        <button
          class="icon"
          :disabled="busy"
          :aria-label="$t('刷新')"
          @click="
            reload();
            fnosTasks?.refresh();
          "
        >
          <RefreshCw />
        </button>
      </div>
      <p v-if="error" class="error" role="alert">{{ $t(error) }}</p>
      <div
        v-if="
          overview &&
          data?.activity &&
          (data.activity.running || data.activity.queued || data.activity.ready)
        "
        class="task-activity"
      >
        <strong v-if="status.fnosImport && fnosActive">{{
          $t("全部任务")
        }}</strong>
        <span
          ><b>{{ data.activity.running }}</b> {{ $t("处理中") }}</span
        >
        <span v-if="data.activity.encoding"
          ><b>{{ data.activity.encoding }}</b> {{ $t("编码中") }}</span
        >
        <span v-if="data.activity.waitingResources"
          ><b>{{ data.activity.waitingResources }}</b>
          {{ $t("等待资源") }}</span
        >
        <span v-if="data.activity.ready"
          ><b>{{ data.activity.ready }}</b> {{ $t("已就绪待提交") }}</span
        >
        <span
          ><b>{{ data.activity.queued }}</b> {{ $t("排队中") }}</span
        >
        <span v-if="data.activity.perMinute"
          >{{ $t("近期入库") }}
          <b>{{
            data.activity.perMinute.toLocaleString(locale, {
              maximumFractionDigits: 1,
            })
          }}</b>
          {{ $t("项/分钟") }}</span
        >
        <span v-if="data.activity.minutes"
          >{{ $t("预计剩余") }} <b>{{ data.activity.minutes }}</b>
          {{ $t("分钟") }}</span
        >
      </div>
      <div v-if="batch" class="row sub">
        <Button variant="ghost" :disabled="busy" @click="back"
          ><ArrowLeft />{{ $t("返回") }}</Button
        ><strong>{{ batch.title }}</strong>
        <Button
          v-if="data && data.attention > (canRetryBatch ? data.failed : 0)"
          :disabled="busy"
          @click="update(() => authorizeBatch({ batch: batch!.id }))"
          >{{ $t("重新授权此批次") }}</Button
        >
      </div>
      <div v-if="batch && confirming === batch.id && discardPlan" class="stack">
        <strong>{{
          discardPlan.all ? $t("停止并放弃全部未完成任务") : $t("放弃异常任务")
        }}</strong>
        <small class="notice">{{
          $t(
            "将永久删除本批次中的 {count} 个未发布文件。已完成的文件会保留。此操作无法撤销。",
            { count: discardPlan.assets.length },
          )
        }}</small>
        <div class="row">
          <Button :disabled="busy" @click="confirming = ''">{{
            $t("取消")
          }}</Button>
          <Button variant="danger" :disabled="busy" @click="discardConfirmed">{{
            $t("确认放弃")
          }}</Button>
        </div>
      </div>
      <div v-else-if="batch && data?.total" class="batch-actions">
        <Button
          v-if="canRetryBatch"
          :disabled="busy"
          @click="update(() => retryBatch({ batch: batch!.id }))"
          >{{ $t("全部重试") }}</Button
        >
        <Button
          v-if="data.attention"
          variant="ghost"
          :disabled="busy"
          @click="reviewDiscard(false)"
          ><Trash2 />{{ $t("放弃异常任务") }}</Button
        >
        <Button variant="ghost" :disabled="busy" @click="reviewDiscard(true)"
          ><Trash2 />{{ $t("停止并放弃全部未完成任务") }}</Button
        >
      </div>
      <button
        v-if="tab === '历史记录' && status.fnosImport"
        ref="historyEntry"
        class="batch-row fnos-entry"
        type="button"
        @click="openHistory"
      >
        <HardDrive aria-hidden="true" /><strong>{{
          $t("fnOS导入记录")
        }}</strong>
        <ChevronRight aria-hidden="true" />
      </button>
      <div
        v-if="tab === '历史记录' && (data?.total || filtered)"
        class="row sub"
      >
        <small>{{ $t(filtered ? "处理提示" : "已完成") }}</small>
        <Button
          v-if="data?.notices || filtered"
          variant="ghost"
          :disabled="busy"
          :aria-pressed="filtered"
          @click="navigate(tab, 0, undefined, !filtered)"
          >{{ $t(filtered ? "全部" : "仅看提示")
          }}<span v-if="!filtered" aria-hidden="true"
            >({{ data?.notices }})</span
          ></Button
        >
      </div>
      <div v-if="tab === '待补传' && count > 1" class="row sub">
        <button
          class="icon"
          :disabled="busy || !index"
          :aria-label="$t('上一批')"
          @click="navigate(tab, 0, undefined, false, index - 1)"
        >
          <ChevronLeft />
        </button>
        <span>{{ $t("导入批次") }} {{ index + 1 }} / {{ count }}</span>
        <button
          class="icon"
          :disabled="busy || index + 1 >= count"
          :aria-label="$t('下一批')"
          @click="navigate(tab, 0, undefined, false, index + 1)"
        >
          <ChevronRight />
        </button>
      </div>
      <div ref="scroller" class="task-scroll" :aria-busy="busy">
        <template v-if="tab === '待补传'">
          <div v-if="open" :key="open.id" class="stack">
            <strong
              >{{ $t("未提交的导入 ·") }}
              {{ $t("{count} 项", { count: open.count }) }}</strong
            >
            <small v-if="open.processing.image || open.processing.video">{{
              processingSummary(open.processing)
            }}</small>
            <progress
              :max="open.count"
              :value="open.count - open.remaining"
              :aria-label="$t('待补传')"
            />
            <p v-if="open.recipients" class="notice">
              {{
                $t("已共享给 {count} 人。接收者也可下载自动保留的原文件。", {
                  count: open.recipients,
                })
              }}
            </p>
            <div class="commands">
              <Button
                v-if="!open.remaining"
                variant="primary"
                :disabled="busy"
                @click="update(() => commitImport({ batch: open!.id }), true)"
                >{{ $t("完成这批导入") }}</Button
              >
              <strong v-else>{{ $t("待补传") }} · {{ open.remaining }}</strong>
              <Button
                variant="ghost"
                :disabled="busy"
                @click="confirming = open.id"
                ><Trash2 />{{ $t("放弃该批次") }}</Button
              >
            </div>
            <div v-if="confirming === open.id" class="stack">
              <p class="notice">{{ $t("将删除本批次已上传的临时文件。") }}</p>
              <div class="commands">
                <Button :disabled="busy" @click="confirming = ''">{{
                  $t("取消")
                }}</Button><Button
                  variant="danger"
                  :disabled="busy"
                  @click="update(() => abortImport({ batch: open!.id }))"
                  >{{ $t("确认放弃") }}</Button
                >
              </div>
            </div>
            <label v-for="m in open.missing" :key="m.id" class="resume"
              ><span>{{ m.name }}</span
              ><span><CloudUpload />{{ $t("重新选择") }}</span
              ><input
                type="file"
                :disabled="busy"
                @change="resume(open.id, m, $event)"
            /></label>
          </div>
          <div v-else-if="!busy && !error" class="task-empty">
            <Inbox />{{ $t("没有待补传的文件") }}
          </div>
        </template>
        <template v-else-if="data">
          <FnosTasks
            ref="fnosTasks"
            v-if="status.fnosImport && overview"
            :history="false"
            :pulse="pulse"
            @active="fnosActive = $event"
            @batch="navigate(tab, 0, $event)"
            @refresh="
              reload();
              emit('refresh');
            "
          />
          <template v-if="overview">
            <button
              v-if="count"
              class="batch-row"
              :disabled="busy"
              @click="navigate('待补传')"
            >
              <CloudUpload /><span
                >{{ $t("待补传") }} · {{ $t("导入批次") }} {{ count }}</span
              ><ChevronRight />
            </button>
            <article
              v-if="data.covers.pending || data.covers.failed"
              class="job"
            >
              <strong>{{ $t("文件校验与预览") }}</strong>
              <small v-if="data.covers.pending"
                >{{ $t("评估中 · 剩余 ")
                }}{{ $t("{count} 项", { count: data.covers.pending }) }}</small
              >
              <div v-if="data.covers.failed" class="row">
                <small class="notice"
                  >{{ data.covers.failed }}
                  {{ $t("项未完成，请检查文件后重试") }}</small
                ><Button
                  :disabled="busy"
                  @click="update(() => retryCovers())"
                  >{{ $t("重试") }}</Button
                >
              </div>
            </article>
            <button
              v-for="g in data.groups"
              :key="g.id"
              class="batch-row"
              :disabled="busy"
              @click="navigate(tab, 0, g)"
            >
              <Layers /><span class="group-info"
                ><strong>{{ g.title }}</strong
                ><small
                  >{{ new Date(g.created * 1000).toLocaleString(locale) }} ·
                  {{ g.total - g.remaining }} / {{ g.total }}</small
                >
                <progress
                  :max="g.total"
                  :value="g.total - g.remaining"
                  :aria-label="g.title"
                />
                <span v-if="g.attention" class="notice"
                  >{{ $t("需处理") }} · {{ g.attention }}</span
                ></span
              ><ChevronRight />
            </button>
            <div
              v-if="
                !(status.fnosImport && fnosActive) &&
                !data.activity?.running &&
                !data.activity?.queued &&
                !count &&
                !data.total &&
                !data.covers.pending &&
                !data.covers.failed
              "
              class="task-empty"
            >
              <CloudCheck class="completed" /><strong>{{
                $t("所有任务已完成")
              }}</strong
              ><Button
                variant="ghost"
                :disabled="busy"
                @click="navigate('历史记录')"
                >{{ $t("查看历史记录") }}<ChevronRight
              /></Button>
            </div>
          </template>
          <div v-else-if="!data.items.length" class="task-empty">
            <Clock3 />{{ $t("暂无记录") }}
          </div>
          <article
            v-for="(j, i) in data.items"
            :key="j.id"
            class="job"
            :aria-label="j.path"
          >
            <small v-if="startsFolder(i)" class="history-folder">
              <Folder aria-hidden="true" />
              <span class="truncate" :title="folderPath(j.path)">{{
                folderPath(j.path)
              }}</span>
            </small>
            <div class="row">
              <span class="job-name">
                <strong :title="j.path">{{ j.title }}</strong>
                <small
                  v-if="tab !== '历史记录' && folderPath(j.path)"
                  class="path"
                  :title="folderPath(j.path)"
                  >{{ folderPath(j.path) }}</small
                >
              </span>
              <small
                v-if="j.state !== 'done'"
                :class="{
                  notice: j.state === 'failed' || j.state === 'waiting',
                }"
                >{{ $t(j.stage ? stageLabels[j.stage] : text[j.state]) }}</small
              >
              <small v-else-if="j.mime">{{
                j.mime.split("/")[1]?.toUpperCase()
              }}</small>
            </div>
            <Meter
              v-if="j.state === 'running' && !j.stage"
              :value="j.progress"
              :label="j.progress + '%'"
            />
            <small class="job-size">
              <span v-if="j.original != null"
                >{{ $t("原始") }} {{ bytes(j.original) }}</span
              >
              <span v-else>{{ $t("原始大小未知") }}</span>
              <span v-if="j.state === 'done' && j.mainSize != null">
                · {{ $t(j.outcome ? resultLabels[j.outcome] : "入库后") }}
                <template v-if="j.outcome !== 'kept'">{{
                  bytes(j.mainSize)
                }}</template>
              </span>
            </small>
            <small v-if="j.state !== 'done' && j.mime">{{
              j.mime.split("/")[1]?.toUpperCase()
            }}</small>
            <p v-if="j.notice" class="notice">{{ j.notice }}</p>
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
            <p v-if="j.error">{{ j.error }}</p>
            <Button
              v-if="j.state === 'failed' && !needsAuthorization(j)"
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
        </template>
        <div v-else-if="busy" class="task-empty" role="status">
          {{ $t("加载中…") }}
        </div>
      </div>
      <footer v-if="total > size" class="row task-pages">
        <Button :disabled="busy || !offset" @click="page(offset - size)"
          ><ChevronLeft />{{ $t("上一页") }}</Button
        >
        <small
          >{{ offset + 1 }}–{{ Math.min(total, offset + size) }} /
          {{ total }}</small
        >
        <Button
          :disabled="busy || offset + size >= total"
          @click="page(offset + size)"
          >{{ $t("下一页") }}<ChevronRight
        /></Button>
      </footer>
      <small v-else-if="tab === '当前任务'" class="task-help">{{
        $t("授权有效期为 {count} 小时，锁库将暂停处理。", {
          count: status.hours ?? 0,
        })
      }}</small>
    </section>
  </Modal>
</template>
<style scoped src="./jobs.css"></style>
