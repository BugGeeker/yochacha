<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import { Button, Notice } from "@yochacha/ui";
defineProps<{
  title: string;
  message: string;
}>();
const emit = defineEmits<{ retry: [] }>();
const dialog = ref<HTMLDialogElement>();
onMounted(() => dialog.value?.showModal());
onBeforeUnmount(() => {
  if (dialog.value?.open) dialog.value.close();
});
</script>
<template>
  <dialog
    ref="dialog"
    class="modal offline-dialog"
    role="alertdialog"
    aria-labelledby="offline-dialog-title"
    @cancel.prevent
  >
    <header>
      <h2 id="offline-dialog-title">{{ title }}</h2>
    </header>
    <Notice tone="error">{{ message }}</Notice>
    <footer class="modal-actions">
      <Button variant="primary" @click="emit('retry')">{{
        $t("重新连接")
      }}</Button>
    </footer>
  </dialog>
</template>
<style scoped>
.offline-dialog {
  position: fixed;
  inset: 0;
  width: min(calc(100vw - 32px), 450px);
  height: fit-content;
  margin: auto;
  color: var(--fg);
}
.offline-dialog::backdrop {
  background: #03040787;
}
</style>
