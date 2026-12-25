<script setup lang="ts">
import { ref } from "vue";
import { Modal } from "@yochacha/ui";
import BackupPanel from "../backup/BackupPanel.vue";

const panel = ref<InstanceType<typeof BackupPanel>>();
const open = defineModel<boolean>("open", { required: true });
</script>

<template>
  <Modal v-model:open="open" :busy="panel?.busy" :title="$t('恢复画廊')" wide>
    <BackupPanel ref="panel" setup />
  </Modal>
</template>
