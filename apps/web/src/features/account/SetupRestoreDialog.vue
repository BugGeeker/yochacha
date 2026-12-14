<script setup lang="ts">
import { Modal } from "@yochacha/ui";
import BackupPanel from "../backup/BackupPanel.vue";

const open = defineModel<boolean>("open", { required: true });
</script>

<template>
  <Modal v-model:open="open" :title="$t('恢复画廊')" wide>
    <BackupPanel setup />
  </Modal>
</template>
