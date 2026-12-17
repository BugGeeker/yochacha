<script setup lang="ts">
import { computed } from "vue";
import { Check, Minus } from "@lucide/vue";
const props = withDefaults(
  defineProps<{
    modelValue?: boolean;
    label?: string;
    indeterminate?: boolean;
    disabled?: boolean;
  }>(),
  { modelValue: false },
);
const emit = defineEmits<{ "update:modelValue": [value: boolean] }>();
const checked = computed(() => !!props.modelValue);
const partial = computed(() => !!props.indeterminate && !checked.value);
function click() {
  if (props.disabled) return;
  emit("update:modelValue", props.indeterminate ? true : !checked.value);
}
</script>
<template>
  <button
    type="button"
    class="yo-checkbox"
    :class="{ checked, partial }"
    role="checkbox"
    :aria-checked="checked ? 'true' : partial ? 'mixed' : 'false'"
    :disabled="disabled"
    @click="click"
  >
    <span class="yo-checkbox-box">
      <Check v-if="checked" />
      <Minus v-else-if="partial" />
    </span>
    <span v-if="label || $slots.default" class="yo-checkbox-label"
      ><slot>{{ label }}</slot></span
    >
  </button>
</template>
<style>
.yo-checkbox {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.yo-checkbox-label {
  min-width: 0;
}
.yo-checkbox:disabled {
  cursor: default;
}
.yo-checkbox-box {
  width: 20px;
  height: 20px;
  flex: none;
  display: grid;
  place-items: center;
  border-radius: 6px;
  border: 1px solid #36373e;
  background: #111218a8;
  color: #fff;
  backdrop-filter: blur(8px);
}
.yo-checkbox-box svg {
  width: 14px;
  height: 14px;
  stroke-width: 3;
}
.yo-checkbox.checked .yo-checkbox-box,
.yo-checkbox.partial .yo-checkbox-box {
  background: var(--button);
  border-color: var(--button);
  box-shadow:
    0 1px 3px #0003,
    inset 0 1px #ffffff20;
}
@media (prefers-reduced-motion: no-preference) {
  .yo-checkbox-box {
    transition:
      background-color 0.16s,
      border-color 0.16s,
      box-shadow 0.18s;
  }
  .yo-checkbox-box svg {
    animation: yo-checkbox-checked 0.18s var(--motion-out);
  }
}
@keyframes yo-checkbox-checked {
  from {
    opacity: 0;
    transform: scale(0.8);
  }
}
</style>
