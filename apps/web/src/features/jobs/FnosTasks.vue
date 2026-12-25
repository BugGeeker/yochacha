<script setup lang="ts">
import DiscardDialog from "./DiscardDialog.vue";
import { useDiscardReview } from "./useDiscardReview";
import { stageLabels, memoryHint } from "./stages";
import { onMounted, onUnmounted, ref, shallowRef, watch } from "vue";
import {
  ApiError,
  authorizeFnos,
  pauseFnos,
  type FnosProgress,
  type FnosBatch,
  type BatchSummary,
  fnosFailures,
  listFnosImports,
  retryFnos,
  type FnosFailure,
  type FnosTask,
} from "@yochacha/api-client";
import { Notice, Button, HardDrive, ChevronRight } from "@yochacha/ui";
import { locale, translate } from "../../locale";
import { useAction } from "../../shared/useAction";

const props = defineProps<{ history: boolean; pulse: number }>();
const more = ref(false);
const emit = defineEmits<{
  active: [active: boolean];
  page: [];
  refresh: [];
  batch: [group: BatchSummary];
}>();
const rows = shallowRef<FnosTask[]>([]),
  failures = shallowRef<FnosFailure[]>([]);
const { busy, error, run, submit, submitting } = useAction();
const opened = ref(""),
  offset = ref(0),
  failureOffset = ref(0);
const { confirming, requestReview } = useDiscardReview();
function review(
  event: MouseEvent,
  t: FnosTask,
  action: "cancel" | "all" | "exceptions",
) {
  const name =
    (t.title || translate("fnOS导入")) +
    " · " +
    new Date(t.created * 1000).toLocaleString(locale.value);
  requestReview(
    event,
    action === "cancel"
      ? { kind: "cancel", id: t.id, name }
      : { kind: "fnos", id: t.id, name, all: action === "all" },
  );
}
function finishReview(refresh: boolean) {
  confirming.value = undefined;
  if (refresh) {
    page(offset.value);
    emit("refresh");
  }
}
const states: Record<string, string> = {
  running: "处理中…",
  waiting: "等待授权",
  partial: "部分文件未导入",
  paused: "导入已暂停",
  blocked: "导入中断",
  done: "已提交",
  cancelled: "已取消",
};
const details = ref(""),
  batchOffset = ref(0);
const batchPage = 10;
const number = (n: number) => n.toLocaleString(locale.value);
function percent(t: FnosTask) {
  const ratio =
    t.progress.completed === t.total
      ? 1
      : Math.min(0.999, t.progress.completed / t.total);
  return ratio.toLocaleString(locale.value, {
    style: "percent",
    maximumFractionDigits: 1,
  });
}
function working(t: FnosTask) {
  return (
    t.state === "running" || !!(t.progress.processing || t.progress.queued)
  );
}
function stateLabel(t: FnosTask) {
  if (t.state === "cancelled" && working(t))
    return "已停止导入，继续处理已提交的文件";
  if (t.state === "done") {
    if (t.progress.job_failed || t.progress.waiting) return "需处理";
    if (working(t)) return "处理中…";
    if (t.progress.completed === t.total) return "已完成";
  }
  return states[t.state] ?? "未完成";
}
function breakdown(p: FnosProgress) {
  const stages: [string, number][] = [
    ["待开始", p.pending],
    ["复制中", p.copying],
    ["图片处理中", p.preparing],
    ["已复制待提交", p.copied],
    ["已就绪待提交", p.prepared],
    ["排队中", p.queued],
    ["处理中", p.processing],
    ["等待处理授权", p.waiting],
    ["导入失败", p.failed],
    ["处理失败", p.job_failed],
    ["已取消或已移除", p.unavailable],
  ];
  return stages
    .filter(([, n]) => n)
    .map(([label, n]) => translate(label) + " " + number(n))
    .join(" · ");
}
function historyResult(t: FnosTask) {
  const { completed, unavailable } = t.progress;
  if (t.state === "cancelled") {
    const result = completed
      ? translate("已完成") + " " + number(completed) + " / " + number(t.total)
      : translate("{count} 项", { count: t.total });
    return translate("已取消") + " · " + result;
  }
  const done = translate("已完成 {count} 项", { count: number(completed) });
  return unavailable
    ? done + " · " + translate("已取消或已移除") + " " + number(unavailable)
    : done;
}
function remaining(b: FnosBatch) {
  const p = b.progress;
  return p.queued + p.processing + p.waiting + p.job_failed;
}
function view(t: FnosTask, b: FnosBatch, index: number) {
  emit("batch", {
    id: b.id,
    title:
      (t.title || translate("fnOS导入")) +
      " · " +
      translate("导入批次") +
      " " +
      number(index + 1),
    created: t.created,
    total: b.total,
    remaining: remaining(b),
    attention: b.progress.job_failed + b.progress.waiting,
  });
}
const controller = new AbortController();
let timer: ReturnType<typeof setInterval>;
async function load(at = offset.value): Promise<void> {
  const { items, more: hasMore } = await listFnosImports(
    { query: { offset: at, history: props.history } },
    controller.signal,
  ).catch((e: unknown) => {
    if (
      !controller.signal.aborted &&
      e instanceof ApiError &&
      e.status === 403
    ) {
      rows.value = [];
      failures.value = [];
      more.value = false;
      offset.value = 0;
      emit("active", false);
      emit("refresh");
    }
    throw e;
  });
  if (controller.signal.aborted) return;
  if (at > 0 && !items.length) return load(0);
  more.value = hasMore;
  if (offset.value !== at) emit("page");
  offset.value = at;
  const finished =
    !props.history && rows.value.some(working) && !items.some(working);
  rows.value = items;
  if (finished) emit("refresh");
  emit("active", items.length > 0);
}
function page(at: number) {
  details.value = opened.value = "";
  void run(() => load(at));
}
function show(id: string, at = 0) {
  void run(async () => {
    failures.value = (
      await fnosFailures({ id, query: { offset: at } }, controller.signal)
    ).items;
    opened.value = id;
    failureOffset.value = at;
  });
}
function act(fn: () => Promise<unknown>) {
  void submit(async () => {
    await fn();
    opened.value = "";
    await load(0);
    emit("refresh");
  });
}
defineExpose({
  refresh: () => page(props.history ? offset.value : 0),
  page,
  busy,
  submitting,
  more,
  offset,
});
watch(
  () => props.pulse,
  () => {
    if (
      !confirming.value &&
      !props.history &&
      !rows.value.some(working) &&
      !error.value
    )
      void run(() => load());
  },
);
onMounted(() => {
  emit("active", true);
  page(0);
  if (props.history) return;
  timer = setInterval(() => {
    if (!confirming.value && rows.value.some(working) && !error.value)
      void run(() => load());
  }, 2000);
});
onUnmounted(() => {
  clearInterval(timer);
  controller.abort();
});
</script>
<template>
  <section
    class="nas"
    :class="{ history }"
    v-if="history || rows.length || error || offset"
  >
    <h3 v-if="!history">
      <HardDrive aria-hidden="true" /> {{ $t("fnOS导入") }}
    </h3>
    <Notice v-if="error" tone="error">
      {{ $t(error) }}
      <template #action
        ><Button :disabled="busy" @click="page(offset)">{{
          $t("重试")
        }}</Button></template
      >
    </Notice>
    <p v-else-if="history && !rows.length" class="history-empty" role="status">
      {{ $t(busy ? "加载中…" : "暂无导入记录") }}
    </p>
    <article v-for="t in rows" :key="t.id">
      <div class="row meta">
        <strong v-if="t.title">{{ t.title }}</strong>
        <small>{{
          new Date(t.created * 1000).toLocaleString(locale, {
            month: "short",
            day: "numeric",
            hour: "2-digit",
            minute: "2-digit",
          })
        }}</small>
        <span v-if="history && !t.title">{{ historyResult(t) }}</span>
      </div>
      <span v-if="history && t.title">{{ historyResult(t) }}</span>
      <div v-if="!history" class="row meta">
        <strong
          :class="{
            attention:
              t.cause ||
              t.failed ||
              t.progress.waiting ||
              t.progress.job_failed,
          }"
          >{{ $t(stateLabel(t)) }}</strong
        >
        <span
          >{{ stateLabel(t) === "已完成" ? "" : $t("已完成") + " "
          }}{{ number(t.progress.completed) }} / {{ number(t.total)
          }}<template v-if="t.total"> · {{ percent(t) }}</template></span
        >
      </div>
      <progress
        v-if="!history && t.total"
        :value="t.progress.completed"
        :max="t.total"
        :aria-label="$t('已完成')"
      />
      <small v-if="!history && breakdown(t.progress)">{{
        breakdown(t.progress)
      }}</small>
      <Notice v-if="t.error" tone="error" compact role="note">{{
        $t(t.error)
      }}</Notice>
      <small v-if="t.cause === 'storage_full'">{{
        $t("请释放空间后重试。")
      }}</small>
      <small v-else-if="t.cause === 'source'">{{
        $t("请检查源目录和访问权限后重试。")
      }}</small>
      <small v-else-if="t.cause === 'database'">{{
        $t("请检查服务日志，确认数据库可写后重试。")
      }}</small>
      <small v-else-if="t.cause === 'database_busy'">{{
        $t("请稍后重试。")
      }}</small>
      <small v-if="t.state === 'running'"
        >{{ $t("授权到期") }} ·
        {{ new Date(t.expires * 1000).toLocaleString(locale) }}</small
      >
      <details v-if="!history && t.stages?.length" class="stages">
        <summary>
          {{ $t("当前处理阶段") }} · {{ number(t.stages.length) }}
        </summary>
        <div v-for="(item, i) in t.stages" :key="i">
          <span class="truncate" :title="item.title">{{ item.title }}</span>
          <small>{{ $t(stageLabels[item.stage]) }}</small>
          <small
            class="memory-hint"
            v-if="item.stage === 'waitingResources' && item.memoryWait"
            >{{ memoryHint(item.memoryWait) }}</small
          >
        </div>
      </details>
      <button
        v-if="t.batches.length > (history ? 1 : 0)"
        class="history-toggle"
        :aria-expanded="details === t.id"
        @click="
          details = details === t.id ? '' : t.id;
          batchOffset = 0;
        "
      >
        {{ $t("导入批次") }} ({{ number(t.batches.length) }})
        <span v-if="!history && t.submitted < t.total">
          · {{ $t("已提交") }} {{ number(t.submitted) }} / {{ number(t.total) }}
        </span>
        <ChevronRight aria-hidden="true" />
      </button>
      <div v-if="details === t.id" class="batches">
        <div
          class="batch"
          v-for="(b, i) in t.batches.slice(
            batchOffset,
            batchOffset + batchPage,
          )"
          :key="b.id"
        >
          <strong>{{
            $t("第 {number} 批", { number: number(batchOffset + i + 1) })
          }}</strong>
          <span v-if="history && b.progress.completed === b.total">{{
            $t("{count} 项", { count: b.total })
          }}</span>
          <span v-else
            >{{ $t("已完成") }} {{ number(b.progress.completed) }} /
            {{ number(b.total) }}</span
          >
          <Button
            v-if="!history && remaining(b)"
            variant="ghost"
            @click="view(t, b, batchOffset + i)"
            >{{ $t("处理详情") }}<ChevronRight
          /></Button>
          <small v-if="breakdown(b.progress)">{{
            breakdown(b.progress)
          }}</small>
        </div>
        <div v-if="t.batches.length > batchPage" class="inline">
          <Button :disabled="!batchOffset" @click="batchOffset -= batchPage">{{
            $t("上一页")
          }}</Button>
          <Button
            :disabled="batchOffset + batchPage >= t.batches.length"
            @click="batchOffset += batchPage"
            >{{ $t("下一页") }}</Button
          >
        </div>
      </div>
      <div
        v-if="!history && !['done', 'cancelled'].includes(t.state)"
        class="inline"
      >
        <Button
          v-if="t.state === 'running'"
          :disabled="busy"
          @click="act(() => pauseFnos({ id: t.id }))"
          >{{ $t("暂停导入") }}</Button
        >
        <Button
          v-if="['waiting', 'paused', 'blocked'].includes(t.state)"
          :disabled="busy"
          @click="act(() => authorizeFnos({ id: t.id }))"
          >{{
            $t(
              t.state === "waiting" || t.expires <= Date.now() / 1000
                ? "重新授权并继续"
                : t.state === "paused"
                  ? "继续导入"
                  : "重试",
            )
          }}</Button
        >
        <Button
          v-if="t.failed"
          :disabled="busy"
          :aria-expanded="opened === t.id"
          @click="opened === t.id ? (opened = '') : show(t.id)"
          >{{ $t("失败明细") }}</Button
        >
        <Button
          v-if="
            t.failed ||
            t.progress.job_failed ||
            t.progress.waiting ||
            (t.state === 'waiting' && !t.error)
          "
          variant="ghost"
          :disabled="busy"
          @click="review($event, t, 'exceptions')"
          >{{ $t("放弃异常任务") }}</Button
        >
        <Button
          variant="ghost"
          :disabled="busy"
          @click="review($event, t, 'all')"
          >{{ $t("停止并放弃全部未完成任务") }}</Button
        >
        <Button
          variant="ghost"
          :disabled="busy"
          @click="review($event, t, 'cancel')"
          >{{ $t("取消导入") }}</Button
        >
      </div>
      <template v-if="opened === t.id">
        <small>{{ $t("重试将读取该路径下的当前文件，请先核对。") }}</small>
        <div v-for="f in failures" :key="f.asset" class="row failure">
          <span
            >{{ f.path }}<small>{{ $t(f.reason) }}</small></span
          >
          <Button
            v-if="t.state === 'partial'"
            :disabled="busy"
            @click="
              act(() => retryFnos({ id: t.id, body: { asset: f.asset } }))
            "
            >{{ $t("重试") }}</Button
          >
        </div>
        <div v-if="t.failed > 20" class="inline">
          <Button
            :disabled="busy || !failureOffset"
            @click="show(t.id, failureOffset - 20)"
            >{{ $t("上一页") }}</Button
          >
          <Button
            :disabled="busy || failureOffset + 20 >= t.failed"
            @click="show(t.id, failureOffset + 20)"
            >{{ $t("下一页") }}</Button
          >
        </div>
      </template>
    </article>
    <div v-if="!history && (offset || more)" class="inline">
      <Button :disabled="busy || !offset" @click="page(offset - 20)">{{
        $t("上一页")
      }}</Button>
      <Button :disabled="busy || !more" @click="page(offset + 20)">{{
        $t("下一页")
      }}</Button>
    </div>
    <DiscardDialog
      v-if="confirming"
      :target="confirming"
      @close="finishReview"
    />
  </section>
</template>
<style scoped>
.stages {
  min-width: 0;
  font-size: 13px;
}
.memory-hint {
  grid-column: 1 / -1;
}
.stages summary {
  color: var(--accent);
  cursor: pointer;
  padding-block: 6px;
}
.stages div {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 12px;
  align-items: baseline;
  padding-block: 5px;
}

.nas {
  border-bottom: 1px solid var(--line);
  padding: 6px 4px 12px;
  margin-bottom: 8px;
  font-variant-numeric: tabular-nums;
}
.nas.history {
  margin: 0;
  border: 0;
  padding-block: 0;
}
.history-empty {
  display: grid;
  place-items: center;
  min-height: min(220px, 34dvh);
}
.history-toggle {
  min-height: 44px;
  width: 100%;
}
.history-toggle svg:last-child {
  margin-left: auto;
}
.history-toggle[aria-expanded="true"] svg:last-child {
  transform: rotate(90deg);
}
.history-toggle,
.nas h3 {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  color: var(--accent);
}
article {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 6px;
  padding: 10px 0 2px;
  overflow-wrap: anywhere;
}
article + article {
  border-top: 1px solid var(--line);
  margin-top: 8px;
}
.meta {
  flex-wrap: wrap;
  gap: 4px 12px;
}
.meta strong {
  font-weight: 550;
}
.batches {
  border-left: 2px solid var(--line);
  padding-left: 12px;
}
.batch {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 12px;
  padding: 8px 0;
}
.batch small {
  width: 100%;
}
.batch + .batch {
  border-top: 1px solid var(--line);
}
article small {
  line-height: 1.6;
}
article .history-toggle {
  text-align: left;
}
.attention {
  color: #f2c98d;
}
progress {
  width: 100%;
  height: 6px;
  accent-color: var(--accent);
}
.inline {
  flex-wrap: wrap;
}
.inline :deep(.btn) {
  max-width: 100%;
  height: auto;
  white-space: normal;
  padding-block: 6px;
}
.inline:empty {
  display: none;
}
.failure {
  padding: 8px 0;
  border-top: 1px solid var(--line);
}
.failure small {
  display: block;
}
.failure :deep(.btn) {
  flex: none;
}
@media (max-width: 600px) {
  .nas :deep(.btn) {
    min-height: 44px;
  }
}
</style>
