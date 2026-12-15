<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { Button, Download, Modal } from "@yochacha/ui";
import {
  ApiError,
  previewCollectionDownload,
  createCollectionDownload,
  collectionArchiveUrl,
  type Card,
  type DownloadPreview,
  type DownloadSelection,
} from "@yochacha/api-client";
import { downloadMedia, playback } from "../media/variants";
import { locale } from "../../locale";
import { bytes, message } from "../../shared/format";

const props = defineProps<{
  id: string;
  grant?: string | null;
  cards?: Card[];
  disabled?: boolean;
}>();
const open = defineModel<boolean>("open", { default: false });
const busy = ref(false),
  error = ref(""),
  prepared = ref<number>(),
  summary = ref<DownloadPreview>(),
  notice = ref("");
const selection = computed<DownloadSelection>(() => ({
  all: props.cards === undefined,
  items: props.cards?.map((c) => c.id) ?? [],
  grant: props.grant,
}));
let current: AbortController | undefined;
let timer: number | undefined;
function reset() {
  current?.abort();
  current = undefined;
  busy.value = false;
  open.value = false;
  summary.value = undefined;
  prepared.value = undefined;
  error.value = "";
}
watch(
  [
    locale,
    () => props.id,
    () => props.disabled,
    () => JSON.stringify(selection.value),
  ],
  () => {
    reset();
    notice.value = "";
  },
);
onBeforeUnmount(() => {
  reset();
  clearTimeout(timer);
});

async function start() {
  if (busy.value || props.disabled) return;
  reset();
  notice.value = "";
  const signal = (current = new AbortController()).signal;
  busy.value = true;
  const single = props.cards?.length === 1 ? props.cards[0] : undefined;
  open.value = !single;
  try {
    if (single) {
      const [main] = await playback(single, signal);
      if (signal.aborted) return;
      if (!main) throw Error("下载失败，请刷新后重试");
      await downloadMedia(single, main);
    } else {
      const result = await previewCollectionDownload(
        { id: props.id, body: selection.value },
        signal,
      );
      if (!signal.aborted) summary.value = result;
    }
  } catch (e) {
    if (!signal.aborted) {
      error.value = message(e);
      open.value = true;
    }
  } finally {
    if (!signal.aborted) busy.value = false;
  }
}
async function confirm() {
  if (!current || busy.value || props.disabled || !summary.value) return;
  busy.value = true;
  error.value = "";
  const { signal } = current;
  const { request, token, name, bytes: total } = summary.value;
  const input = {
    id: props.id,
    body: { selection: selection.value, request, token },
  };
  try {
    let ticket = await createCollectionDownload(input, signal);
    while ("prepared" in ticket) {
      if (signal.aborted) return;
      prepared.value = Math.min(
        99,
        Math.floor((ticket.prepared / total) * 100),
      );
      ticket = await createCollectionDownload(input, signal);
    }
    if (signal.aborted) return;
    const link = document.createElement("a");
    link.href = collectionArchiveUrl({ id: props.id, downloadId: ticket.id });
    link.download = name;
    link.click();
    reset();
    notice.value = new Date(ticket.expires * 1000).toLocaleString(
      locale.value,
      { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" },
    );
    clearTimeout(timer);
    timer = window.setTimeout(() => (notice.value = ""), 6500);
  } catch (e) {
    if (signal.aborted) return;
    busy.value = false;
    if (e instanceof ApiError && e.status === 409) {
      await start();
      if (summary.value) error.value = "作品集已变更，请重新确认";
    } else error.value = message(e);
  }
}
</script>
<template>
  <Button
    v-if="cards"
    class="download-selection"
    :disabled="disabled || !cards.length"
    :loading="busy && !open"
    @click="start"
  >
    <Download />{{ $t("下载") }}
  </Button>
  <button
    v-else
    type="button"
    class="icon"
    :title="$t('下载作品集（ZIP）')"
    :aria-label="$t('下载作品集（ZIP）')"
    :disabled="disabled || busy"
    @click="start"
  >
    <Download />
  </button>
  <Modal
    v-if="open"
    :open="open"
    :title="$t(cards ? '下载所选作品' : '下载作品集')"
    @update:open="reset"
  >
    <div class="stack">
      <div v-if="summary" class="download-summary">
        <strong>{{ summary.name }}</strong>
        <p>
          {{ $t("{count} 项作品", { count: summary.count }) }} ·
          {{ $t("文件合计") }}
          {{ bytes(summary.bytes) }}
        </p>
      </div>
      <p v-if="busy" role="status">
        {{ $t(summary ? "正在准备 ZIP…" : "正在统计文件…") }}
        <span v-if="prepared !== undefined">{{ prepared }}%</span>
      </p>
      <p v-if="error" role="alert" class="error">{{ $t(error) }}</p>
      <footer class="row">
        <Button @click="reset">{{ $t("取消") }}</Button>
        <Button
          v-if="summary"
          variant="primary"
          :loading="busy"
          @click="confirm"
          ><Download />{{ $t("下载 ZIP") }}</Button
        >
        <Button v-else-if="error" variant="primary" @click="start">{{
          $t("重试")
        }}</Button>
      </footer>
    </div>
  </Modal>
  <Teleport to="body">
    <div v-if="notice" class="download-notice" role="status">
      <Download />
      <div>
        {{ $t("下载已交给浏览器") }}
        <p>{{ $t("可在浏览器下载列表中续传，有效期至") }} {{ notice }}</p>
      </div>
    </div>
  </Teleport>
</template>
<style scoped>
.download-summary {
  padding: 14px 16px;
  background: #ffffff06;
  border: 1px solid var(--line);
  border-radius: 10px;
}
.download-summary strong {
  font-weight: 550;
}
.download-summary p,
.download-notice p {
  margin-top: 5px;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
.download-notice {
  display: flex;
  align-items: center;
  gap: 12px;
  position: fixed;
  bottom: calc(24px + env(safe-area-inset-bottom));
  left: 50%;
  transform: translateX(-50%);
  z-index: 20;
  background: var(--panel);
  border: 1px solid var(--line);
  padding: 12px 16px;
  box-shadow: 0 8px 35px #0006;
  border-radius: 12px;
  width: max-content;
  max-width: calc(100vw - 32px);
  pointer-events: none;
  font-size: 14px;
}
.download-notice svg {
  color: var(--accent);
  flex: none;
}
</style>
