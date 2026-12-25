<script setup lang="ts">
import { computed, inject, ref } from "vue";
import {
  updateCategory,
  createCategory,
  deleteCategory,
} from "@yochacha/api-client";
import { categories, presets } from "./categories";
import { Notice, ConfirmDialog, Tag, SelectField } from "@yochacha/ui";
import { translate } from "../locale";
import { message } from "./format";
const rows = inject(categories)!;
const model = defineModel<string>({ default: "" });
const props = defineProps<{ filter?: boolean; inherit?: boolean }>();
const emptyValue = "\u0000";
const categoryOptions = computed(() => [
  {
    value: emptyValue,
    label: translate(
      props.filter ? "全部类别" : props.inherit ? "沿用作品集" : "未分类",
    ),
  },
  ...(props.filter ? [{ value: "none", label: translate("未分类") }] : []),
  ...presets.map((item) => ({
    value: item.id,
    label: translate(item.name),
  })),
  ...rows.value.map((row) => ({ value: row.id, label: row.name })),
]);
const layoutOptions = computed(() =>
  presets.map((item) => ({ value: item.id, label: translate(item.layout) })),
);
function setCategory(value: string) {
  model.value = value === emptyValue ? "" : value;
}
const current = computed(() => rows.value.find((r) => r.id === model.value));
const editing = ref("");
function edit() {
  if (!current.value) return;
  editing.value = current.value.id;
  name.value = current.value.name;
  layout.value = current.value.presentation;
  adding.value = true;
}
const adding = ref(false),
  name = ref(""),
  layout = ref("book"),
  busy = ref(false),
  error = ref("");
const removing = ref<{ id: string; name: string }>();
async function update() {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    if (removing.value) {
      const { id } = removing.value;
      await deleteCategory({ id });
      rows.value = rows.value.filter((row) => row.id !== id);
      if (model.value === id) model.value = "";
      removing.value = undefined;
    } else {
      const body = { name: name.value.trim(), presentation: layout.value };
      const row = editing.value
        ? await updateCategory({ id: editing.value, body })
        : await createCategory({ body });
      rows.value = [...rows.value.filter((r) => r.id !== row.id), row];
      editing.value = "";
      model.value = row.id;
      adding.value = false;
      name.value = "";
    }
  } catch (e) {
    error.value = message(e);
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <div class="category-field">
    <SelectField
      :label="$t('藏品类别')"
      :options="categoryOptions"
      :model-value="model || emptyValue"
      :disabled="busy || adding"
      @update:model-value="setCategory"
    />
    <button
      type="button"
      v-if="!props.filter && !adding"
      :aria-label="$t('自定义类别')"
      :title="$t('自定义类别')"
      @click="adding = true"
    >
      ＋
    </button>
    <button
      type="button"
      v-if="props.filter && current && !adding"
      @click="edit"
    >
      {{ $t("编辑") }}
    </button>
    <button
      v-if="props.filter && current && !adding"
      type="button"
      :disabled="busy"
      @click="
        error = '';
        removing = current;
      "
    >
      {{ $t("删除类别") }}
    </button>
    <template v-if="adding">
      <input
        v-model="name"
        maxlength="48"
        :placeholder="$t('类别名称')"
        :aria-label="$t('类别名称')"
        @keydown.enter.prevent="name.trim() && update()"
      />
      <SelectField
        :label="$t('展示方式')"
        :options="layoutOptions"
        v-model="layout"
      />
      <button type="button" :disabled="busy || !name.trim()" @click="update()">
        {{ $t(editing ? "保存" : "创建") }}
      </button>
      <button
        type="button"
        @click="
          adding = false;
          editing = '';
          name = '';
        "
      >
        {{ $t("取消") }}
      </button>
    </template>
    <ConfirmDialog
      v-if="removing"
      :title="$t('删除类别')"
      :subject="removing.name"
      :icon="Tag"
      :confirm-label="$t('删除类别')"
      trash
      :busy="busy"
      :error="error && $t(error)"
      @confirm="update()"
      @cancel="
        removing = undefined;
        error = '';
      "
    >
      <p>{{ $t("只删除这个类别，所有藏品都会保留。") }}</p>
    </ConfirmDialog>
    <Notice compact tone="error" v-else-if="error">{{ $t(error) }}</Notice>
  </div>
</template>
<style scoped>
.category-field {
  display: flex;
  gap: 6px;
  align-items: center;
  flex-wrap: wrap;
}
.category-field :deep(.yo-select-trigger),
.category-field input {
  width: auto;
  max-width: 100%;
  flex: 1;
  min-width: 7.5em;
  min-height: var(--form-control-height);
}
.category-field :deep(.yo-select-trigger span) {
  overflow: hidden;
  text-overflow: ellipsis;
}
.category-field > button:not(.yo-select-trigger) {
  min-width: 36px;
  min-height: 36px;
  border: 1px solid #8885;
  border-radius: 10px;
  cursor: pointer;
  padding: 0 9px;
}
</style>
