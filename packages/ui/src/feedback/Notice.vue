<script setup lang="ts">
import { CircleAlert, CircleCheck, Info, TriangleAlert } from "@lucide/vue";
import type { Component } from "vue";
const icons = {
  info: Info,
  success: CircleCheck,
  warning: TriangleAlert,
  error: CircleAlert,
};
withDefaults(
  defineProps<{
    tone?: keyof typeof icons;
    icon?: Component;
    title?: string;
    compact?: boolean;
  }>(),
  { tone: "info" },
);
</script>

<template>
  <div
    class="feedback"
    :class="[tone, { compact, actionable: !!$slots.action }]"
    :role="tone === 'error' ? 'alert' : 'status'"
    :tabindex="tone === 'error' ? -1 : undefined"
    aria-atomic="true"
  >
    <component
      :is="icon ?? icons[tone]"
      class="feedback-icon"
      aria-hidden="true"
    />
    <div class="feedback-text">
      <strong v-if="title">{{ title }}</strong>
      <slot />
    </div>
    <slot name="action" />
  </div>
</template>

<style scoped>
.feedback {
  --signal: var(--accent);
  display: flex;
  align-items: flex-start;
  gap: 10px;
  min-width: 0;
  padding: 11px 13px;
  border-radius: var(--radius-control);
  background: color-mix(in srgb, var(--signal) 8%, transparent);
  color: var(--fg);
  font-size: 13px;
  line-height: 1.6;
  text-align: start;
  font-weight: 400;
  overflow-wrap: anywhere;
}
.feedback.success {
  --signal: #85d7b5;
}
.feedback.warning {
  --signal: #f2c98d;
}
.feedback.error {
  --signal: #ffaca9;
}
.feedback.compact {
  padding: 0;
  gap: 7px;
  background: none;
  color: var(--muted);
}
.feedback-icon {
  flex: none;
  margin-top: 2px;
  color: var(--signal);
  width: 17px;
  height: 17px;
}
.feedback-text {
  min-width: 0;
  flex: 1;
  text-wrap: pretty;
}
.feedback-text strong {
  display: block;
  font-size: 14px;
  font-weight: 550;
  margin-bottom: 3px;
  color: var(--fg);
}
.feedback-text:has(strong) {
  color: var(--muted);
}

.feedback.actionable {
  align-items: center;
}
.feedback.actionable .feedback-icon {
  margin-top: 0;
}
.feedback :deep(.btn) {
  flex: none;
  min-height: 40px;
  max-width: 45%;
  white-space: normal;
  height: auto;
}
.toast-stack > .feedback {
  width: fit-content;
  max-width: min(100%, 460px);
  background: var(--surface-dialog);
  border-radius: var(--radius-card);
  border: 1px solid var(--glass-edge);
  box-shadow: var(--menu-shadow);
  padding: 12px 16px;
}
</style>
