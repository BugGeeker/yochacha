<script setup lang="ts">
import { Notice } from "@yochacha/ui";
defineProps<{ password: string }>();
</script>
<template>
  <Notice
    compact
    tone="warning"
    v-if="password && Array.from(password).length < 10"
    >{{
      $t("可以使用此密码。短密码更容易被猜中，建议使用更长的独立密码。")
    }}</Notice
  >
</template>
