<script setup lang="ts">
import { Button, X } from "@yochacha/ui";
import type { Studio } from "@yochacha/api-client";
import type { Mode } from "./useGalleryRoute";
defineProps<{
  tags: string[];
  mode: Mode;
  studios: Studio[];
  studioKey: string;
}>();
const emit = defineEmits<{ studio: [value: string] }>();
const issue = defineModel<string>("issue", { required: true });
function setIssue(event: Event) {
  const input = event.target as HTMLInputElement;
  if (input.validity.valid) issue.value = input.value;
}
const selected = defineModel<string[]>("selected", { required: true });
const include = defineModel<boolean>("include", { required: true });
</script>
<template>
  <div class="chips inline">
    <template v-if="mode !== 'assets'">
      <select
        v-if="studios.length || studioKey"
        :value="studioKey"
        :aria-label="$t('厂牌')"
        @change="emit('studio', ($event.target as HTMLSelectElement).value)"
      >
        <option value="">{{ $t("全部厂牌") }}</option>
        <option value="none">{{ $t("未指定厂牌") }}</option>
        <option v-for="s in studios" :key="s.id" :value="s.id">
          {{ s.name }}
        </option>
      </select>
      <input
        type="number"
        :value="issue"
        @input="setIssue"
        inputmode="numeric"
        min="1"
        max="4294967295"
        step="1"
        :aria-label="$t('期号')"
        :placeholder="$t('期号')"
      />
    </template>
    <label v-for="t in tags" :key="t"
      ><input type="checkbox" v-model="selected" :value="t" />{{ t }}</label
    >
    <small v-if="!tags.length">{{ $t("编辑作品或作品集时可添加标签") }}</small>
    <label v-if="mode === 'assets'"
      ><input type="checkbox" v-model="include" />{{
        $t("关联作品集标签")
      }}</label
    >
    <Button
      variant="ghost"
      v-if="selected.length || issue || include || studioKey"
      @click="
        selected = [];
        issue = '';
        include = false;
        if (studioKey) emit('studio', '');
      "
      ><X />{{ $t("清空") }}</Button
    >
  </div>
</template>
<style scoped>
.chips select {
  width: auto;
  max-width: 100%;
}
.chips input[type="number"] {
  width: 9em;
}
</style>
