<script setup lang="ts">
import { Modal, Button } from "@yochacha/ui";
const open = defineModel<boolean>("open", { required: true });
const emit = defineEmits<{ confirm: [] }>();
</script>
<template>
  <Modal v-model:open="open" :title="$t('退出登录？')">
    <div class="stack">
      <p>{{ $t("仅退出当前会话，不影响其他设备。") }}</p>
      <footer class="row">
        <Button @click="open = false">{{ $t("取消") }}</Button>
        <Button variant="danger" @click="emit('confirm')">{{
          $t("确认退出")
        }}</Button>
      </footer>
    </div>
  </Modal>
</template>
