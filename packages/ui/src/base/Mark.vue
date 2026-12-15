<script setup lang="ts">
defineProps<{ version?: string }>();
</script>
<template>
  <span class="brand">
    <img src="/favicon.svg?v=2" width="28" height="28" alt="" />
    Yochacha <small v-if="version">v{{ version }}</small>
  </span>
</template>
<style scoped>
.brand small {
  color: var(--muted);
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  margin-left: -3px;
  padding-top: 3px;
}
</style>
