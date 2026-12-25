<script setup lang="ts">
import { ref, watch } from "vue";
import { Dialog } from "@ark-ui/vue/dialog";
import { X } from "@lucide/vue";
defineOptions({ inheritAttrs: false });
const props = defineProps<{
  title: string;
  wide?: boolean;
  portalTarget?: HTMLElement;
  busy?: boolean;
  alert?: boolean;
  initialFocusEl?: () => HTMLElement | null;
}>();
const open = defineModel<boolean>("open", { required: true });
const heading = ref<HTMLElement>();
// Disabling the submit button can drop keyboard focus onto the page.
watch(
  () => props.busy,
  (busy, wasBusy) => {
    if (busy || !wasBusy) return;
    const panel = heading.value?.parentElement;
    if (!panel || panel.closest("[inert]")) return;
    const problem = panel.querySelector<HTMLElement>('.feedback[role="alert"]');
    const focusLost = document.activeElement === document.body;
    if (problem && (focusLost || panel.contains(document.activeElement)))
      problem.focus();
    else if (focusLost) (props.initialFocusEl?.() ?? panel).focus();
  },
  { flush: "post" },
);
</script>
<template>
  <Dialog.Root
    v-model:open="open"
    :role="alert ? 'alertdialog' : 'dialog'"
    :initial-focus-el="initialFocusEl"
    :close-on-escape="!busy"
    :close-on-interact-outside="!busy && !alert"
    lazy-mount
    unmount-on-exit
    ><Teleport :to="portalTarget ?? 'body'"
      ><Dialog.Backdrop class="backdrop" /><Dialog.Positioner class="positioner"
        ><Dialog.Content
          v-bind="$attrs"
          class="modal"
          :aria-busy="busy"
          :class="{ wide }"
          ><header ref="heading" class="row">
            <Dialog.Title>{{ title }}</Dialog.Title><Dialog.CloseTrigger
              class="icon"
              :disabled="busy"
              :aria-label="$t('关闭')"
              ><X
            /></Dialog.CloseTrigger>
          </header>
          <Dialog.Description v-if="$slots.description" as-child>
            <slot name="description" />
          </Dialog.Description>
          <slot /></Dialog.Content></Dialog.Positioner></Teleport
  ></Dialog.Root>
</template>
