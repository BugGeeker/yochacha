<script setup lang="ts">
import { Progress } from "@ark-ui/vue/progress";
defineProps<{ value: number; label: string }>();
</script>
<template>
  <Progress.Root :modelValue="value"
    ><Progress.Label class="muted">{{ label }}</Progress.Label
    ><Progress.Track class="track"
      ><Progress.Range class="bar" /></Progress.Track
  ></Progress.Root>
</template>
