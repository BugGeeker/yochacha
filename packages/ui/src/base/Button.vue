<script setup lang="ts">
import { Button as BaseButton } from "../shadcn-vue/button";
import { Spinner } from "../shadcn-vue/spinner";
defineProps<{
  disabled?: boolean;
  variant?: "primary" | "ghost" | "danger";
  type?: "submit" | "button" | "reset";
  loading?: boolean;
}>();
const variants = {
  primary: "default",
  ghost: "ghost",
  danger: "destructive",
} as const;
</script>
<template>
  <BaseButton
    :type="type ?? 'button'"
    class="btn"
    :class="variant"
    :variant="variant ? variants[variant] : 'secondary'"
    :disabled="disabled || loading"
    :aria-busy="loading || undefined"
  >
    <Spinner v-if="loading" aria-hidden="true" /><slot />
  </BaseButton>
</template>
