<script setup lang="ts">
import { ref, type Component } from "vue";
import { Trash2 } from "@lucide/vue";
import Notice from "./Notice.vue";
import Modal from "./Modal.vue";
import Button from "../base/Button.vue";

const props = defineProps<{
  title: string;
  subject?: string;
  icon?: Component;
  detail?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  busy?: boolean;
  disabled?: boolean;
  error?: string;
  neutral?: boolean;
  trash?: boolean;
  portalTarget?: HTMLElement;
}>();
const emit = defineEmits<{ cancel: []; confirm: [] }>();
const actions = ref<HTMLElement>();
function cancel() {
  if (!props.busy) emit("cancel");
}
</script>

<template>
  <Modal
    :alert="!neutral"
    :open="true"
    :title="title"
    :busy="busy"
    :portal-target="portalTarget"
    :initial-focus-el="() => actions?.querySelector('button') ?? null"
    @update:open="!$event && cancel()"
  >
    <template #description>
      <div class="review">
        <slot name="preview" />
        <div v-if="subject" class="subject">
          <component :is="icon" v-if="icon" aria-hidden="true" />
          <strong dir="auto">{{ subject }}</strong>
          <span v-if="detail" aria-live="polite">{{ detail }}</span>
        </div>
        <slot />
      </div>
    </template>
    <div v-if="$slots.fields" class="review fields"><slot name="fields" /></div>
    <Notice v-if="error" tone="error">{{ error }}</Notice>
    <footer ref="actions" class="modal-actions">
      <Button :disabled="busy" @click="cancel">{{
        cancelLabel ?? $t("取消")
      }}</Button>
      <Button
        v-if="confirmLabel"
        :class="{ 'confirm-danger': !neutral }"
        :variant="neutral ? 'primary' : 'danger'"
        :disabled="disabled"
        :loading="busy"
        @click="!busy && !disabled && emit('confirm')"
      >
        <Trash2 v-if="trash && !busy" aria-hidden="true" />{{ confirmLabel }}
      </Button>
    </footer>
  </Modal>
</template>

<style scoped>
.fields,
.feedback {
  margin-top: 14px;
}
.review {
  display: grid;
  gap: 14px;
  grid-template-columns: minmax(0, 1fr);
  overflow-wrap: anywhere;
}
.subject {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px;
  background: var(--surface-card);
  border-radius: var(--radius-control);
}
.subject > svg {
  color: var(--accent);
  flex: none;
}
.subject strong {
  min-width: 0;
  font-weight: 550;
  max-height: 20dvh;
  overflow: auto;
}
.subject span {
  margin-left: auto;
  flex: none;
  max-width: 45%;
  color: var(--muted);
  text-align: end;
  font-variant-numeric: tabular-nums;
}
.review :deep(p) {
  line-height: 1.65;
  text-wrap: pretty;
}
</style>
