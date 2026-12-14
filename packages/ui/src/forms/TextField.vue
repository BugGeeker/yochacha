<script setup lang="ts">
import { Input } from "../shadcn-vue/input";
defineOptions({ inheritAttrs: false });
defineProps<{ label: string }>();
const model = defineModel<string>({ required: true });
</script>
<template>
  <label class="field"
    ><span>{{ label }}</span
    ><Input
      v-bind="$attrs"
      :model-value="model"
      @update:model-value="model = String($event)"
  /></label>
</template>
