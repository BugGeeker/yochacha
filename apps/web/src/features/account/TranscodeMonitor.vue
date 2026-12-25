<script setup lang="ts">
import { Notice } from "@yochacha/ui";
import { onMounted, onUnmounted, ref } from "vue";
import {
  getTranscodeResources,
  type TranscodeResources,
} from "@yochacha/api-client";
import { locale, translate } from "../../locale";

defineProps<{ fast: boolean }>();
const data = ref<TranscodeResources>();
const failed = ref(false);
let controller: AbortController | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let sampled = false;
const warming = ref(true);
function memory(mib?: number | null) {
  if (mib == null) return translate("暂不可用");
  return mib >= 1024
    ? (mib / 1024).toLocaleString(locale.value, { maximumFractionDigits: 2 }) +
        " GiB"
    : mib + " MiB";
}
async function poll() {
  if (document.hidden) return;
  const request = new AbortController();
  controller = request;
  try {
    const next = await getTranscodeResources(request.signal);
    if (request.signal.aborted) return;
    data.value = next;
    warming.value = !sampled && next.cpu == null;
    sampled = true;
    failed.value = false;
  } catch {
    if (!request.signal.aborted) failed.value = true;
  } finally {
    if (!request.signal.aborted) timer = setTimeout(poll, 3000);
  }
}
function stop() {
  controller?.abort();
  clearTimeout(timer);
  sampled = false;
}
function visibility() {
  stop();
  if (!document.hidden) void poll();
}
onMounted(() => {
  document.addEventListener("visibilitychange", visibility);
  void poll();
});
onUnmounted(() => {
  document.removeEventListener("visibilitychange", visibility);
  stop();
});
</script>
<template>
  <section class="resources" aria-labelledby="transcode-monitor">
    <Notice tone="warning" v-if="fast">{{
      $t("高性能模式最多预留服务可用总内存的 80%，可能影响其他服务。")
    }}</Notice>
    <strong id="transcode-monitor">{{ $t("实时转码状态") }}</strong>
    <small v-if="failed">{{ $t("暂不可用") }}</small>
    <small v-else-if="!data">{{ $t("采样中…") }}</small>
    <template v-else>
      <dl>
        <div>
          <dt>{{ $t("编码中") }}</dt>
          <dd>{{ data.encoding }}</dd>
        </div>
        <div>
          <dt>{{ $t("等待资源") }}</dt>
          <dd>{{ data.waitingResources }}</dd>
        </div>
        <div>
          <dt>{{ $t("已占名额 / 当前上限") }}</dt>
          <dd>{{ data.busy }} / {{ data.capacity }}</dd>
        </div>
        <div>
          <dt>{{ $t("主进程 CPU") }} · {{ data.cpus }} {{ $t("核") }}</dt>
          <dd>
            {{
              data.cpu == null
                ? $t(warming ? "采样中…" : "暂不可用")
                : data.cpu.toFixed(1) + "%"
            }}
          </dd>
        </div>
        <div>
          <dt>{{ $t("主进程常驻内存") }}</dt>
          <dd>{{ memory(data.rssMib) }}</dd>
        </div>
        <div>
          <dt>{{ $t("已预留 / 转码预算") }}</dt>
          <dd>{{ memory(data.reservedMib) }} / {{ memory(data.budgetMib) }}</dd>
        </div>
        <div>
          <dt>{{ $t("可用内存 / 主机总量") }}</dt>
          <dd>{{ memory(data.availableMib) }} / {{ memory(data.hostMib) }}</dd>
        </div>
        <div v-if="data.containerMib != null">
          <dt>{{ $t("容器内存上限") }}</dt>
          <dd>{{ memory(data.containerMib) }}</dd>
        </div>
      </dl>
      <Notice v-if="data.pressure" tone="warning">{{
        $t("内存紧张，已降低并发。")
      }}</Notice>
      <Notice v-else-if="data.waitingResources" tone="warning">{{
        $t("部分任务正在等待内存额度。")
      }}</Notice>
      <small v-else-if="data.capacity < data.configured">{{
        $t("资源受限，当前上限低于已保存的设置。")
      }}</small>
      <small v-else-if="data.busy >= data.capacity">{{
        $t("已达到当前并发上限。")
      }}</small>
      <small>{{
        $t("主进程用量不含 FFmpeg。预留额度用于调度，实际占用会随任务变化。")
      }}</small>
    </template>
  </section>
</template>
<style scoped>
.resources {
  display: grid;
  gap: 8px;
  padding: 14px 0;
  border-bottom: 1px solid var(--line);
  font-size: 13px;
  min-width: 0;
  overflow-wrap: anywhere;
}
dl {
  margin: 0;
  display: grid;
  gap: 12px;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 150px), 1fr));
}
dl div {
  min-width: 0;
}
dt,
small {
  font-size: 12px;
  line-height: 1.5;
}
dt {
  opacity: 0.78;
}
dd {
  margin: 3px 0 0;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
</style>
