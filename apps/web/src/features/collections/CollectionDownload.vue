<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { Notice, Button, Download, Modal, Meter } from "@yochacha/ui";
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
const actions = ref<HTMLElement>();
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
      const main = await playback(single, signal);
      if (signal.aborted) return;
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
  prepared.value = undefined;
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
        Math.floor((ticket.prepared / Math.max(1, total)) * 100),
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
    variant="ghost"
    :aria-label="$t('下载')"
    :title="$t('下载')"
    :disabled="disabled || !cards.length"
    :loading="busy && !open"
    @click="start"
  >
    <Download v-if="!busy || open" /><span>{{ $t("下载") }}</span>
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
    :initial-focus-el="() => actions?.querySelector('button') ?? null"
    :title="$t(cards ? '下载所选作品' : '下载作品集')"
    @update:open="reset"
  >
    <template #description>
      <div class="stack">
        <Notice
          v-if="summary"
          class="download-summary"
          :icon="Download"
          :title="summary.name"
        >
          {{ $t("{count} 项作品", { count: summary.count }) }} ·
          {{ $t("文件合计") }} {{ bytes(summary.bytes) }}
        </Notice>
        <Meter
          v-if="busy && prepared !== undefined"
          :value="prepared"
          :label="$t('正在准备 ZIP…') + ' ' + prepared + '%'"
        />
        <p v-else-if="busy" role="status">
          {{ $t(summary ? "正在准备 ZIP…" : "正在统计文件…") }}
        </p>
        <Notice v-if="error" tone="error">{{ $t(error) }}</Notice>
      </div>
    </template>
    <footer ref="actions" class="modal-actions">
      <Button @click="reset">{{ $t("取消") }}</Button>
      <Button v-if="summary" variant="primary" :loading="busy" @click="confirm"
        ><Download v-if="!busy" />{{ $t("下载 ZIP") }}</Button
      >
      <Button v-else-if="error" variant="primary" @click="start">{{
        $t("重试")
      }}</Button>
    </footer>
  </Modal>
  <Teleport to="#app-notices">
    <Notice
      v-if="notice"
      class="download-notice"
      tone="success"
      :icon="Download"
      :title="$t('下载已交给浏览器')"
    >
      {{ $t("可在浏览器下载列表中续传，有效期至") }} {{ notice }}
    </Notice>
  </Teleport>
</template>
<style scoped>
.download-summary {
  background: var(--surface-card);
  font-variant-numeric: tabular-nums;
}
</style>
