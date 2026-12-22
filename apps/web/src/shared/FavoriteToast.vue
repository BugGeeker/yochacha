<script setup lang="ts">
import { useFavorites } from "./favorites";
const { notice, prompt } = useFavorites();
</script>
<template>
  <p v-if="notice && !prompt" class="favorite-toast" role="status">
    {{ $t(notice) }}
  </p>
</template>
<style scoped>
.favorite-toast {
  position: fixed;
  bottom: calc(30px + env(safe-area-inset-bottom));
  left: 50%;
  transform: translateX(-50%);
  z-index: 40;
  margin: 0;
  width: max-content;
  max-width: 90vw;
  padding: 11px 19px;
  background: var(--surface-dialog);
  border: 1px solid var(--glass-edge);
  border-radius: 22px;
  box-shadow: 0 6px 25px #0004;
  pointer-events: none;
}
</style>
