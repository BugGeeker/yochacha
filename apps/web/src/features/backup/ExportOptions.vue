<script setup lang="ts">
import { computed } from "vue";
import { SelectField } from "@yochacha/ui";
import { translate } from "../../locale";
const mode = defineModel<"browser" | "server" | "stream">({ required: true });
const modeOptions = computed(
  () =>
    [
      { value: "browser", label: translate("后台生成，完成后下载") },
      { value: "stream", label: translate("实时流式下载") },
      { value: "server", label: translate("保存至服务器备份目录") },
    ] as const,
);
</script>
<template>
  <div class="field">
    <span>{{ $t("导出方式") }}</span>
    <SelectField
      :label="$t('导出方式')"
      :options="modeOptions"
      v-model="mode"
    />
  </div>
  <small>{{
    mode === "stream"
      ? $t("不暂存完整备份，下载中断需重新导出。")
      : $t("关闭页面后继续打包。开始后新增的内容留到下一次快照。")
  }}</small>
</template>
