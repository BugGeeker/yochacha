<script setup lang="ts">
import { ConfirmDialog } from "@yochacha/ui";
const open = defineModel<boolean>("open", { required: true });
const emit = defineEmits<{ confirm: [] }>();
</script>
<template>
  <ConfirmDialog
    v-if="open"
    neutral
    :title="$t('退出登录？')"
    :confirm-label="$t('确认退出')"
    @cancel="open = false"
    @confirm="emit('confirm')"
  >
    <p>{{ $t("仅退出当前会话，不影响其他设备。") }}</p>
  </ConfirmDialog>
</template>
