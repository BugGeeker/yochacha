<script setup lang="ts">
import { computed, watch } from "vue";
import { Bookmark, Heart } from "@yochacha/ui";
import type { Card } from "@yochacha/api-client";
import { useFavorites } from "./favorites";
const props = defineProps<{ card: Card; overlay?: boolean }>();
const { user, observe, members, saving, toggle, prompt } = useFavorites();
watch(
  () => props.card.id,
  (id, _, cleanup) => {
    if (props.card.kind !== "pdf") cleanup(observe(id));
  },
  { immediate: true },
);
const liked = computed(() => !!members.get(props.card.id)?.includes(user));
const saved = computed(
  () => !!members.get(props.card.id)?.some((i) => i !== user),
);
</script>
<template>
  <div v-if="card.kind !== 'pdf'" class="favorite-actions" :class="{ overlay }">
    <button
      type="button"
      :aria-label="$t(liked ? '取消喜欢' : '喜欢')"
      :title="$t(liked ? '取消喜欢' : '喜欢')"
      :aria-pressed="liked"
      :disabled="saving.has(card.id)"
      @click.stop="toggle(card)"
    >
      <Heart />
    </button>
    <button
      type="button"
      :aria-label="$t('收藏到收藏夹')"
      :title="$t('收藏到收藏夹')"
      :aria-pressed="saved"
      :disabled="saving.has(card.id)"
      @click.stop="prompt = { mode: 'choose', card }"
    >
      <Bookmark />
    </button>
  </div>
</template>
<style scoped>
.favorite-actions {
  display: flex;
  align-items: center;
  flex: none;
  gap: 1px;
}
.overlay {
  position: absolute;
  top: 7px;
  right: 7px;
  border-radius: 24px;
  background: #12131ab8;
  color: white;
  backdrop-filter: blur(10px);
  box-shadow: inset 0 0 0 1px #ffffff24;
}
.favorite-actions button {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  color: inherit;
  border-radius: 50%;
}
.favorite-actions button:hover {
  background: #ffffff1c;
}
.favorite-actions svg {
  width: 18px;
  height: 18px;
  stroke-width: 1.9;
}
.favorite-actions button[aria-pressed="true"] {
  color: #c5bcff;
}
.favorite-actions button:first-child[aria-pressed="true"] {
  color: #ff708f;
}
.favorite-actions [aria-pressed="true"] svg {
  fill: currentColor;
}
@media (pointer: coarse) {
  .favorite-actions button {
    width: 41px;
    height: 42px;
  }
}
</style>
