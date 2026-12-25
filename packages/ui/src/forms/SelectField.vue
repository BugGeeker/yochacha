<script setup lang="ts" generic="T extends string">
import {
  SelectRoot,
  SelectTrigger,
  SelectValue,
  SelectIcon,
  SelectPortal,
  SelectContent,
  SelectViewport,
  SelectItem,
  SelectItemIndicator,
  SelectItemText,
} from "reka-ui";
import { ChevronDown, Check } from "@lucide/vue";
const props = defineProps<{
  label: string;
  options: readonly { value: T; label: string; disabled?: boolean }[];
  disabled?: boolean;
  portalTarget?: string;
}>();
const model = defineModel<T>({ required: true });
function update(value: unknown) {
  const next = props.options.find((option) => option.value === value);
  if (next && !next.disabled && !props.disabled) model.value = next.value;
}
</script>
<template>
  <SelectRoot
    :model-value="model"
    :disabled="disabled"
    @update:model-value="update"
  >
    <SelectTrigger class="yo-select-trigger" :aria-label="label"
      ><slot name="prefix" /><SelectValue /><SelectIcon as-child
        ><ChevronDown /></SelectIcon
    ></SelectTrigger>
    <SelectPortal :to="portalTarget">
      <SelectContent
        position="popper"
        align="end"
        :side-offset="6"
        :collision-padding="12"
        class="yo-select-menu glass-menu"
      >
        <SelectViewport>
          <SelectItem
            v-for="option in options"
            :key="option.value"
            :value="option.value"
            :disabled="option.disabled"
            class="yo-select-item"
          >
            <SelectItemText>{{
              option.label
            }}</SelectItemText><SelectItemIndicator
              ><Check
            /></SelectItemIndicator>
          </SelectItem>
        </SelectViewport>
      </SelectContent>
    </SelectPortal>
  </SelectRoot>
</template>
<style>
.yo-select-trigger,
.yo-select-item {
  display: inline-flex;
  justify-content: space-between;
  align-items: center;
  font-size: 13px;
  min-height: 35px;
  gap: 12px;
  white-space: nowrap;
}
.yo-select-trigger {
  padding: 0 11px 0 13px;
  border-radius: var(--radius-control);
  color: #dedee7;
  border: 1px solid var(--glass-edge);
  background: var(--surface-input);
  transition:
    background 0.14s,
    border-color 0.14s;
}
.yo-select-trigger:hover {
  background: #202126;
  border-color: #494a52;
}
.yo-select-trigger[data-state="open"] {
  border-color: #898bf4;
}
.yo-select-trigger svg {
  width: 15px;
  height: 15px;
  color: var(--muted);
  transition: transform 0.18s var(--motion-out);
}
.yo-select-trigger > span {
  overflow: hidden;
  text-overflow: ellipsis;
}
.field .yo-select-trigger {
  width: 100%;
  min-height: var(--form-control-height);
}
.yo-select-trigger[data-state="open"] > svg:last-child {
  transform: rotate(180deg);
}
.yo-select-menu {
  z-index: 50;
  padding: 4px;
  min-width: max(148px, var(--reka-select-trigger-width));
  max-height: var(--reka-select-content-available-height);
  transform-origin: var(--reka-select-content-transform-origin);
  animation: yo-open-menu 0.16s var(--motion-out);
}
.yo-select-item {
  display: flex;
  cursor: pointer;
  padding: 0 10px;
  border-radius: 10px;
  outline: none;
}
.yo-select-item[data-highlighted] {
  background: var(--surface-selected);
}
.yo-select-item[data-state="checked"] {
  color: #bebfff;
}
.yo-select-item[data-disabled] {
  opacity: 0.45;
  cursor: not-allowed;
}
.yo-select-item > span:first-child {
  overflow: hidden;
  text-overflow: ellipsis;
}
.yo-select-item svg {
  display: block;
  width: 15px;
}
@media (pointer: coarse), (max-width: 850px) {
  .yo-select-trigger,
  .yo-select-item {
    min-height: 44px;
    font-size: 14px;
  }
  .yo-select-trigger {
    gap: 8px;
    padding-inline: 10px;
  }
}
@keyframes yo-open-menu {
  from {
    opacity: 0;
    transform: scale(0.96) translateY(-3px);
  }
}
</style>
