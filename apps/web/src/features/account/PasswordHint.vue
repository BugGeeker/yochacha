<script setup lang="ts">
defineProps<{ password: string }>();
</script>
<template>
  <small v-if="password && Array.from(password).length < 10" role="status">{{
    $t("可以使用此密码。短密码更容易被猜中，建议使用更长的独立密码。")
  }}</small>
</template>
