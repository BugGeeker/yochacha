<script setup lang="ts">
import { ArrowUp } from "@lucide/vue";
defineProps<{ visible: boolean }>();
const emit = defineEmits<{ activate: [] }>();
</script>
<template>
  <button
    type="button"
    :aria-label="$t('回到顶部')"
    class="back-to-top"
    :aria-hidden="!visible"
    :inert="!visible"
    @click="emit('activate')"
  >
    <ArrowUp aria-hidden="true" />
  </button>
</template>
<style scoped>
.back-to-top {
  position: fixed;
  z-index: 6;
  right: calc(16px + env(safe-area-inset-right, 0px));
  bottom: calc(20px + env(safe-area-inset-bottom, 0px));
  width: 46px;
  height: 46px;
  display: grid;
  place-items: center;
  background: var(--panel);
  color: var(--fg);
  border: 1px solid #ffffff29;
  box-shadow: 0 4px 18px #0005;
  border-radius: 50%;
  touch-action: manipulation;
  transition:
    opacity 160ms ease,
    transform 160ms ease,
    visibility 0s;
}
.back-to-top[aria-hidden="true"] {
  pointer-events: none;
  opacity: 0;
  visibility: hidden;
  transform: translateY(5px);
  transition-delay: 0s, 0s, 160ms;
}
.back-to-top:active {
  transform: scale(0.96);
}
.back-to-top:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 3px;
}
@media (prefers-reduced-motion: reduce) {
  .back-to-top,
  .back-to-top[aria-hidden="true"] {
    transition: none;
    transform: none;
  }
}
</style>
