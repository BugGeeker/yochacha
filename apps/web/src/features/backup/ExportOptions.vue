<script setup lang="ts">
const mode = defineModel<"browser" | "server" | "stream">({ required: true });
</script>
<template>
  <label class="field"
    >{{ $t("导出方式")
    }}<select v-model="mode">
      <option value="browser">{{ $t("后台生成，完成后下载") }}</option>
      <option value="stream">{{ $t("实时流式下载") }}</option>
      <option value="server">{{ $t("保存至服务器备份目录") }}</option>
    </select></label
  >
  <small>{{
    mode === "stream"
      ? $t("不暂存完整备份，下载中断需重新导出。")
      : $t("关闭页面后继续打包。开始后新增的内容留到下一次快照。")
  }}</small>
</template>
