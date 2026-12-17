<script setup lang="ts">
import CategoryField from "../../shared/CategoryField.vue";
import { Button, CheckBoxField, SelectField, X } from "@yochacha/ui";
import { computed } from "vue";
import type { Studio } from "@yochacha/api-client";
import { translate } from "../../locale";
import type { Mode } from "./useGalleryRoute";
const category = defineModel<string>("category", { required: true }),
  format = defineModel<string>("format", { required: true });
const props = defineProps<{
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
function toggleTag(tag: string, checked: boolean) {
  selected.value = checked
    ? [...selected.value, tag]
    : selected.value.filter((t) => t !== tag);
}
const include = defineModel<boolean>("include", { required: true });
const emptyValue = "\u0000";
const formatOptions = computed(() => [
  { value: emptyValue, label: translate("全部格式") },
  { value: "pdf", label: "PDF" },
  { value: "image", label: translate("图片") },
  { value: "video", label: translate("视频") },
]);
const studioOptions = computed(() => [
  { value: emptyValue, label: translate("全部厂牌") },
  { value: "none", label: translate("未指定厂牌") },
  ...props.studios.map((studio) => ({
    value: studio.id,
    label: studio.name,
  })),
]);
function setFormat(value: string) {
  format.value = value === emptyValue ? "" : value;
}
function setStudio(value: string) {
  emit("studio", value === emptyValue ? "" : value);
}
</script>
<template>
  <div class="chips inline">
    <CategoryField v-model="category" filter />
    <SelectField
      :label="$t('文件格式')"
      :options="formatOptions"
      :model-value="format || emptyValue"
      @update:model-value="setFormat"
    />
    <template v-if="props.mode !== 'assets'">
      <SelectField
        v-if="props.studios.length || props.studioKey"
        :label="$t('厂牌')"
        :options="studioOptions"
        :model-value="props.studioKey || emptyValue"
        @update:model-value="setStudio"
      />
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
    <CheckBoxField
      v-for="t in props.tags"
      :key="t"
      :model-value="selected.includes(t)"
      :label="t"
      @update:model-value="toggleTag(t, $event)"
    />
    <small v-if="!props.tags.length">{{
      $t("编辑作品或作品集时可添加标签")
    }}</small>
    <CheckBoxField
      v-if="props.mode === 'assets'"
      v-model="include"
      :label="$t('关联作品集标签')"
    />
    <Button
      variant="ghost"
      v-if="
        category ||
        format ||
        selected.length ||
        issue ||
        include ||
        props.studioKey
      "
      @click="
        selected = [];
        category = '';
        format = '';
        issue = '';
        include = false;
        if (props.studioKey) emit('studio', '');
      "
      ><X />{{ $t("清空") }}</Button
    >
  </div>
</template>
<style scoped>
.chips > :deep(.yo-select-trigger),
.chips input[type="number"] {
  min-height: var(--form-control-height);
}
.chips > :deep(.yo-select-trigger) {
  width: auto;
  max-width: 100%;
  min-width: 0;
}
.chips > :deep(.yo-select-trigger span) {
  overflow: hidden;
  text-overflow: ellipsis;
}
.chips input[type="number"] {
  width: 9em;
}
.chips :deep(.yo-checkbox) {
  font-size: 13px;
}
</style>
