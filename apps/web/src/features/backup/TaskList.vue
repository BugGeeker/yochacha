<script setup lang="ts">
import { locale } from "../../locale";
import { Notice, Meter, Button, Download } from "@yochacha/ui";
import type { Task } from "@yochacha/api-client";
import { kinds, progress } from "./progress";
import { download } from "./useBackupTasks";
defineProps<{
  items: Task[];
  rates: Record<string, string>;
  days?: number;
  busy: boolean;
}>();
const emit = defineEmits<{ clear: [id: string]; stop: [id: string] }>();
const date = (time: number) =>
  new Date(time * 1000).toLocaleString(locale.value);
</script>
<template>
  <template v-if="items.length">
    <hr />
    <div class="row">
      <h3>{{ $t("任务") }}</h3>
      <small>{{
        $t("临时文件默认保留 {count} 天", { count: days ?? 7 })
      }}</small>
    </div>
    <div class="stack task-row" v-for="t in items" :key="t.id">
      <div class="row">
        <strong>{{ $t(kinds[t.kind]) }}</strong><small>{{
          date(t.updated)
        }}</small>
      </div>
      <Meter
        v-if="t.total && ['packing', 'upload', 'snapshot'].includes(t.phase)"
        :value="Math.floor((t.done * 100) / t.total)"
        :label="progress(t)"
      />
      <small
        v-else-if="!(t.kind === 'server' && t.phase === 'ready' && t.error)"
        >{{ progress(t) }}</small
      >
      <small v-if="t.phase === 'packing'">{{ rates[t.id] }}</small>
      <small
        v-if="
          ['upload', 'browser'].includes(t.kind) &&
          ['upload', 'ready'].includes(t.phase)
        "
        >{{ $t("保留至") }} {{ date(t.updated + (days ?? 7) * 86400) }}</small
      >
      <Notice v-if="t.error" tone="error" compact role="note">{{
        t.error
      }}</Notice>
      <small v-if="t.kind === 'server' && t.phase === 'ready'"
        >{{ t.id }}.ycb</small
      >
      <div class="inline">
        <Button
          v-if="t.kind === 'browser' && t.phase === 'ready'"
          @click="download(t.id)"
          ><Download />{{ $t("下载备份") }}</Button
        >
        <Button
          variant="ghost"
          v-if="
            ['server', 'browser'].includes(t.kind) &&
            ['snapshot', 'packing'].includes(t.phase)
          "
          :disabled="busy"
          @click="emit('stop', t.id)"
          >{{ $t("停止备份") }}</Button
        >
        <Button
          variant="ghost"
          v-if="
            [
              'failed',
              'preview',
              'done',
              'ready',
              'upload',
              'cancelled',
            ].includes(t.phase) && !(t.kind === 'server' && t.phase === 'ready')
          "
          :disabled="busy"
          @click="emit('clear', t.id)"
          >{{ $t("清理临时记录与文件") }}</Button
        >
      </div>
    </div>
  </template>
</template>
