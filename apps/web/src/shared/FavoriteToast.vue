<script setup lang="ts">
import { Notice } from "@yochacha/ui";
import { useFavorites } from "./favorites";
const { notice, prompt } = useFavorites();
</script>
<template>
  <Notice v-if="notice && !prompt" class="favorite-toast" :tone="notice.tone">
    {{ $t(notice.text) }}
  </Notice>
</template>
