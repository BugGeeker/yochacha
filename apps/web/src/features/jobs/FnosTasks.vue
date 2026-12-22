<script setup lang="ts">
import { onMounted, onUnmounted, ref, shallowRef } from "vue";
import {
  authorizeFnos,
  cancelFnosImport,
  fnosFailures,
  listFnosImports,
  retryFnos,
  previewDiscard,
  confirmDiscard,
  type DiscardPlan,
  type FnosFailure,
  type FnosTask,
} from "@yochacha/api-client";
import { Button, HardDrive, ChevronRight } from "@yochacha/ui";
import { locale } from "../../locale";
import { useAction } from "../../shared/useAction";

const props = defineProps<{ history: boolean }>();
const more = ref(false);
const expanded = ref(false);
const emit = defineEmits<{ active: [active: boolean]; refresh: [] }>();
const rows = shallowRef<FnosTask[]>([]),
  failures = shallowRef<FnosFailure[]>([]);
const { busy, error, run } = useAction();
const opened = ref(""),
  confirming = ref(""),
  offset = ref(0),
  failureOffset = ref(0);
const discard = shallowRef<DiscardPlan>();
function review(id: string, all: boolean) {
  void run(async () => {
    discard.value = await previewDiscard({
      batch: "fnos:" + id,
      query: { all },
    });
    confirming.value = id;
  });
}
function confirm(id: string) {
  const body = discard.value;
  act(() =>
    body
      ? confirmDiscard({ batch: "fnos:" + id, body })
      : cancelFnosImport({ id }),
  );
}
const states: Record<string, string> = {
  running: "处理中…",
  waiting: "等待授权",
  partial: "部分文件未导入",
  done: "已提交",
  cancelled: "已取消",
};
const controller = new AbortController();
let timer: ReturnType<typeof setInterval>;
async function load(at = offset.value): Promise<void> {
  const { items, more: hasMore } = await listFnosImports(
    { query: { offset: at, history: props.history } },
    controller.signal,
  );
  if (controller.signal.aborted) return;
  if (at > 0 && !items.length) return load(0);
  more.value = hasMore;
  offset.value = at;
  const finished =
    !props.history &&
    rows.value.some((t) => t.state === "running") &&
    !items.some((t) => t.state === "running");
  rows.value = items;
  if (finished) emit("refresh");
  emit("active", items.length > 0);
}
function page(at: number) {
  opened.value = confirming.value = "";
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
  void run(async () => {
    await fn();
    opened.value = confirming.value = "";
    await load(0);
    emit("refresh");
  });
}
defineExpose({ refresh: () => page(0) });
onMounted(() => {
  emit("active", true);
  page(0);
  if (props.history) return;
  timer = setInterval(() => {
    if (rows.value.some((t) => t.state === "running") && !error.value)
      void run(() => load());
  }, 2000);
});
onUnmounted(() => {
  clearInterval(timer);
  controller.abort();
});
</script>
<template>
  <section class="nas" v-if="rows.length || error || offset">
    <h3 v-if="!history || rows.length < 2">
      <HardDrive aria-hidden="true" /> {{ $t("从 fnOS 导入") }}
    </h3>
    <button
      v-else
      class="history-toggle"
      :aria-expanded="expanded"
      @click="expanded = !expanded"
    >
      <HardDrive aria-hidden="true" />{{ $t("从 fnOS 导入")
      }}<ChevronRight aria-hidden="true" />
    </button>
    <p v-if="error" class="error" role="alert">
      {{ $t(error) }} <Button @click="page(offset)">{{ $t("重试") }}</Button>
    </p>
    <article
      v-for="t in history && !expanded ? rows.slice(0, 1) : rows"
      :key="t.id"
    >
      <div class="row meta">
        <strong
          :class="{ attention: t.state === 'partial' || t.state === 'waiting' }"
        >
          {{ $t(states[t.state] ?? "未完成") }}
          <span v-if="history">{{ t.submitted }} / {{ t.total }}</span>
        </strong>
        <small>{{
          new Date(t.created * 1000).toLocaleString(locale, {
            month: "short",
            day: "numeric",
            hour: "2-digit",
            minute: "2-digit",
          })
        }}</small>
      </div>
      <progress
        v-if="t.state === 'running'"
        :value="t.submitted + t.copied + t.failed"
        :max="t.total"
        :aria-label="$t('处理中…')"
      />
      <small v-if="!history"
        >{{ $t("已提交") }} {{ t.submitted }} / {{ t.total }}
        <template v-if="t.copied">
          · {{ $t("已就绪待提交") }} {{ t.copied }}</template
        >
        <template v-if="t.failed">
          · {{ $t("未完成") }} {{ t.failed }}</template
        >
      </small>
      <small v-if="t.state === 'running'"
        >{{ $t("授权到期") }} ·
        {{ new Date(t.expires * 1000).toLocaleString(locale) }}</small
      >
      <small v-if="t.error && t.state === 'waiting'">{{ $t(t.error) }}</small>
      <div v-if="confirming !== t.id && !history" class="inline">
        <Button
          v-if="t.state === 'waiting'"
          :disabled="busy"
          @click="act(() => authorizeFnos({ id: t.id }))"
          >{{ $t("重新授权此批次") }}</Button
        >
        <Button
          v-if="t.failed"
          :disabled="busy"
          :aria-expanded="opened === t.id"
          @click="opened === t.id ? (opened = '') : show(t.id)"
          >{{ $t("失败明细") }}</Button
        >
        <Button
          v-if="t.failed || t.state === 'waiting'"
          variant="ghost"
          :disabled="busy"
          @click="review(t.id, false)"
          >{{ $t("放弃异常任务") }}</Button
        >
        <Button variant="ghost" :disabled="busy" @click="review(t.id, true)">{{
          $t("停止并放弃全部未完成任务")
        }}</Button>
        <Button
          variant="ghost"
          :disabled="busy"
          @click="
            discard = undefined;
            confirming = t.id;
          "
          >{{ $t("取消导入") }}</Button
        >
      </div>
      <div v-if="confirming === t.id" class="inline">
        <template v-if="discard">
          <strong>{{
            discard.all ? $t("停止并放弃全部未完成任务") : $t("放弃异常任务")
          }}</strong>
          <small>{{
            $t(
              "将放弃 {count} 个未完成任务并清理其库内文件。NAS 原件和已完成的作品不受影响。此操作无法撤销。",
              { count: discard.assets.length },
            )
          }}</small>
        </template>
        <small v-else>{{
          $t("将清理未提交的结果，已入库的作品不受影响。")
        }}</small>
        <Button :disabled="busy" @click="confirming = ''">{{
          $t("返回")
        }}</Button>
        <Button :disabled="busy" variant="danger" @click="confirm(t.id)">{{
          discard ? $t("确认放弃") : $t("取消导入")
        }}</Button>
      </div>
      <template v-if="opened === t.id && confirming !== t.id">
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
    <div
      v-if="(offset || more) && (!history || expanded || rows.length < 2)"
      class="inline"
    >
      <Button :disabled="busy || !offset" @click="page(offset - 20)">{{
        $t("上一页")
      }}</Button>
      <Button :disabled="busy || !more" @click="page(offset + 20)">{{
        $t("下一页")
      }}</Button>
    </div>
  </section>
</template>
<style scoped>
.nas {
  border-bottom: 1px solid var(--line);
  padding: 6px 4px 12px;
  margin-bottom: 8px;
  font-variant-numeric: tabular-nums;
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
.meta span {
  margin-left: 8px;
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
