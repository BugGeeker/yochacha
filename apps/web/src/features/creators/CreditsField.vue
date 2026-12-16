<script setup lang="ts">
import { ref, watch } from "vue";
import type { Creator } from "@yochacha/api-client";
import {
  ArrowLeft,
  ArrowRight,
  ArrowLeftRight,
  CreatorField,
  X,
} from "@yochacha/ui";
import { directoryKey } from "../../shared/studio";

defineProps<{
  options: Creator[];
  disabled?: boolean;
  compact?: boolean;
  menuBoundary?: HTMLElement;
}>();
const model = defineModel<string[]>({ required: true });
const query = ref("");
const order = ref<string[]>();
watch(
  () => JSON.stringify(model.value),
  () => {
    order.value = undefined;
  },
);
function add(name: string) {
  const key = directoryKey(name);
  if (key && !model.value.some((n) => directoryKey(n) === key))
    model.value = [...model.value, name.trim()];
}
function move(index: number, by: number) {
  const names = order.value!;
  const [name] = names.splice(index, 1);
  names.splice(index + by, 0, name!);
}
function done() {
  model.value = order.value!;
  order.value = undefined;
}
</script>

<template>
  <div class="credits-field">
    <CreatorField
      v-model="query"
      :tags="model"
      :options="options"
      :disabled="disabled"
      :sorting="!!order"
      :compact="compact"
      :menu-boundary="menuBoundary"
      @pick="add"
    >
      <template #actions>
        <div v-if="order" class="credit-actions">
          <button type="button" :disabled="disabled" @click="order = undefined">
            {{ $t("取消") }}
          </button>
          <button type="button" :disabled="disabled" @click="done">
            {{ $t("完成") }}
          </button>
        </div>
        <button
          v-else-if="model.length > 1"
          class="sort-credits"
          type="button"
          :disabled="disabled"
          @click="order = model.slice()"
        >
          <ArrowLeftRight />{{ $t("排序") }}
        </button>
      </template>
      <template #tags>
        <span
          v-for="(name, i) in order ?? model"
          :key="name"
          class="credit-tag"
        >
          <button
            v-if="order"
            type="button"
            :disabled="disabled || !i"
            :aria-label="$t('上移') + ' ' + name"
            @click="move(i, -1)"
          >
            <ArrowLeft />
          </button>
          <span class="truncate" :title="name">{{ name }}</span>
          <button
            v-if="order"
            type="button"
            :disabled="disabled || i === order.length - 1"
            :aria-label="$t('下移') + ' ' + name"
            @click="move(i, 1)"
          >
            <ArrowRight />
          </button>
          <button
            v-else
            type="button"
            :disabled="disabled"
            :aria-label="$t('移除署名 {name}', { name })"
            @click="model = model.filter((_, index) => index !== i)"
          >
            <X />
          </button>
        </span>
      </template>
    </CreatorField>
  </div>
</template>
<style scoped>
.credits-field {
  min-width: 0;
  grid-column: 1/-1;
}
.credit-actions,
.sort-credits,
.credit-tag,
.credits-field button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.sort-credits,
.credit-actions {
  font-size: 12px;
  color: #b4b5e6;
  gap: 4px;
}
.credit-actions {
  gap: 14px;
}
.credit-actions button,
.sort-credits {
  min-height: 28px;
}
.credit-tag {
  background: #2a2b46;
  border: 1px solid #414365;
  color: #dadaff;
  border-radius: 6px;
  max-width: 100%;
  font-size: 13px;
  font-weight: 500;
  height: 29px;
}
.credit-tag .truncate:first-child {
  padding-left: 9px;
}
.credit-tag button {
  height: 28px;
  width: 25px;
  flex: none;
  color: #b4b4da;
}
.credits-field button:hover:not(:disabled) {
  color: white;
}
.credits-field button:disabled {
  opacity: 0.4;
}
.credit-tag:has(button:hover:not(:disabled)) {
  background: #38395c;
}
.credits-field svg {
  width: 14px;
  height: 14px;
}
@media (max-width: 870px), (pointer: coarse) {
  .credit-tag {
    height: 32px;
    font-size: 14px;
  }
  .credit-tag button {
    width: 30px;
    height: 32px;
  }
  .credit-actions button,
  .sort-credits {
    min-height: 36px;
  }
}
</style>
