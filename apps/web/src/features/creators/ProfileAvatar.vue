<script setup lang="ts">
import { computed, ref } from "vue";
import type { Photo } from "@yochacha/api-client";
import { picture, position, type Picture } from "./photos";
const props = defineProps<{
  name: string;
  studio?: boolean;
  photo?: Picture;
  avatar?: Photo | null;
}>();
const photo = computed(() => props.photo ?? picture(props.avatar));
const failed = ref("");
const letter = computed(() => Array.from(props.name.trim())[0] || "·");
const colors = [
  "#47436b",
  "#2f5256",
  "#664638",
  "#39566c",
  "#703e55",
  "#505372",
  "#655035",
  "#375652",
];
</script>
<template>
  <span
    class="profile-avatar"
    :class="{ logo: studio }"
    aria-hidden="true"
    :style="{ backgroundColor: colors[letter.codePointAt(0)! % colors.length] }"
  >
    <img
      v-if="photo && failed !== photo.src"
      :key="photo.src"
      :src="photo.src"
      :style="position(photo)"
      loading="lazy"
      decoding="async"
      alt=""
      @error="failed = photo.src"
    />
    <template v-else>{{ letter }}</template>
  </span>
</template>
<style scoped>
.profile-avatar {
  width: var(--portrait, 54px);
  aspect-ratio: 1;
  flex: none;
  display: grid;
  place-items: center;
  overflow: hidden;
  border-radius: 50%;
  font-size: calc(var(--portrait, 54px) * 0.4);
  color: #f6f3ff;
  position: relative;
  box-shadow: 0 0 0 1px #ffffff15;
}
.logo {
  border-radius: 24%;
}
img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
</style>
