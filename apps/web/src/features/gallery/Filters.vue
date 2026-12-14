<script setup lang="ts">
import { Button, X } from "@yochacha/ui";
import type { Mode } from "./useGalleryRoute";
defineProps<{ tags: string[]; mode: Mode }>();
const selected = defineModel<string[]>("selected", { required: true });
const include = defineModel<boolean>("include", { required: true });
</script>
<template>
  <div class="chips inline">
    <label v-for="t in tags" :key="t"
      ><input type="checkbox" v-model="selected" :value="t" />{{ t }}</label
    >
    <small v-if="!tags.length">{{ $t("编辑作品或作品集时可添加标签") }}</small>
    <label v-if="mode === 'assets'"
      ><input type="checkbox" v-model="include" />{{
        $t("关联作品集标签")
      }}</label
    >
    <Button variant="ghost" v-if="selected.length" @click="selected = []"
      ><X />{{ $t("清空") }}</Button
    >
  </div>
</template>
