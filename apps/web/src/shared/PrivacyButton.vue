<script setup lang="ts">
import { inject } from "vue";
import { EyeOff, Image, ImageOff } from "@yochacha/ui";
import { imageVisibility } from "./imageVisibility";
const emit = defineEmits<{ mask: [] }>();
const { enabled, blurred, toggle } = inject(imageVisibility)!;
</script>
<template>
  <button
    v-if="enabled"
    type="button"
    class="icon"
    :title="$t(blurred ? '显示图片' : '模糊图片')"
    :aria-label="$t(blurred ? '显示图片' : '模糊图片')"
    :aria-pressed="blurred"
    @click="toggle"
  >
    <ImageOff v-if="blurred" /><Image v-else />
  </button>
  <button
    v-else
    type="button"
    class="icon"
    :title="$t('快速隐藏 (Shift + Esc)')"
    :aria-label="$t('快速隐藏')"
    @click="emit('mask')"
  >
    <EyeOff />
  </button>
</template>
