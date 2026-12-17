<script setup lang="ts">
defineProps<{ text: string }>();
</script>
<template>
  <span class="compact-select">
    <span aria-hidden="true">{{ text }}</span>
    <slot />
  </span>
</template>
<style scoped>
.compact-select {
  display: inline-grid;
  position: relative;
  align-items: center;
  min-width: 0;
  min-height: 44px;
  max-width: 100%;
}
.compact-select > span {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border: 1px solid var(--glass-edge);
  background: var(--surface-input);
  border-radius: var(--radius-control);
  color: var(--fg);
  font-size: 13px;
  font-weight: 450;
  padding: 0 27px 0 11px;
  line-height: 32px;
}
.compact-select::after {
  content: "";
  position: absolute;
  width: 6px;
  height: 6px;
  right: 13px;
  top: calc(50% - 5px);
  border: solid var(--muted);
  border-width: 0 1.5px 1.5px 0;
  transform: rotate(45deg);
  pointer-events: none;
}
.compact-select:focus-within > span {
  border-color: var(--accent);
}
.compact-select :deep(select) {
  position: absolute;
  inset: 0;
  width: 100%;
  max-width: 100%;
  height: 100%;
  opacity: 0;
  font-size: 16px;
  padding: 0;
}
@media (forced-colors: active) {
  .compact-select :deep(select) {
    opacity: 1;
  }
  .compact-select::after {
    display: none;
  }
}
</style>
