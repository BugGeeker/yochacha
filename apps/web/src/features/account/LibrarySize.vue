<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { getLibraryUsage, type LibraryUsage } from "@yochacha/api-client";
import { Notice, Button, RefreshCw } from "@yochacha/ui";
import { translate } from "../../locale";
import { bytes } from "../../shared/format";
import { useAction } from "../../shared/useAction";

const usage = ref<LibraryUsage>();
const { busy, error, run } = useAction();
const controller = new AbortController();
function refresh() {
  return run(async () => {
    usage.value = await getLibraryUsage(controller.signal);
  });
}
onMounted(refresh);
onUnmounted(() => controller.abort());

const parts = computed(() => {
  const data = usage.value;
  if (!data) return [];
  return [
    { label: translate("图片"), size: data.images, color: "var(--accent)" },
    { label: translate("视频"), size: data.videos, color: "#62cabb" },
    { label: "PDF", size: data.pdf, color: "#efb875" },
    { label: translate("数据库"), size: data.database, color: "#929bad" },
  ];
});
const total = computed(() => parts.value.reduce((n, part) => n + part.size, 0));
function size(n: number) {
  if (n < 1024) return n + " B";
  if (n >= 2 ** 40) return (n / 2 ** 40).toFixed(2) + " TB";
  return bytes(n);
}
</script>

<template>
  <section class="library-size" aria-labelledby="usage-title" :aria-busy="busy">
    <div class="row">
      <h2 id="usage-title">{{ $t("资料库大小") }}</h2>
      <Button variant="ghost" :loading="busy" @click="refresh">
        <RefreshCw v-if="!busy" aria-hidden="true" />
        {{ $t(error ? "重试" : "刷新") }}
      </Button>
    </div>
    <Notice v-if="error" tone="error">
      {{
        $t(usage ? "刷新失败，仍显示上次统计。" : "暂时无法读取资料库大小。")
      }}
    </Notice>
    <template v-if="usage">
      <p class="total" role="status">{{ size(total) }}</p>
      <div class="breakdown" aria-hidden="true">
        <span
          v-for="part in parts"
          :key="part.label"
          :style="{
            width: (total ? (part.size / total) * 100 : 0) + '%',
            background: part.color,
          }"
        />
      </div>
      <dl>
        <div v-for="part in parts" :key="part.label">
          <dt><i :style="{ background: part.color }" />{{ part.label }}</dt>
          <dd>{{ size(part.size) }}</dd>
        </div>
      </dl>
      <p class="hint">
        {{ $t("含所有成员的媒体和预览图，不含备份。") }}
      </p>
    </template>
    <p v-else-if="busy" role="status" class="hint">{{ $t("正在载入…") }}</p>
  </section>
</template>

<style scoped>
.library-size {
  border-top: 1px solid var(--line);
  margin-top: 12px;
  padding-top: 18px;
  font-variant-numeric: tabular-nums;
}
h2 {
  font-size: 16px;
  font-weight: 600;
}
.btn {
  color: var(--muted);
  min-height: 44px;
  padding: 0 10px;
  margin-right: -10px;
  font-size: 13px;
}
.total {
  color: var(--fg);
  font-size: 30px;
  font-weight: 600;
  letter-spacing: -0.025em;
}
.breakdown {
  display: flex;
  overflow: hidden;
  border-radius: var(--radius-pill);
  height: 10px;
  margin: 12px 0 18px;
  background: var(--line);
}
dl {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 14px 20px;
  margin: 0;
}
dt {
  display: flex;
  gap: 7px;
  align-items: center;
  font-size: 13px;
  color: var(--muted);
}
i {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  flex: none;
}
dd {
  margin: 2px 0 0 16px;
  font-size: 15px;
  font-weight: 500;
}
.hint {
  margin-top: 18px;
  font-size: 13px;
  color: var(--muted);
}
@media (max-width: 600px) {
  dl {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
