<script setup lang="ts">
import { Dialog } from "@ark-ui/vue/dialog";
import { X } from "@lucide/vue";
defineOptions({ inheritAttrs: false });
defineProps<{
  title: string;
  wide?: boolean;
  portalTarget?: HTMLElement;
  busy?: boolean;
}>();
const open = defineModel<boolean>("open", { required: true });
</script>
<template>
  <Dialog.Root v-model:open="open" lazy-mount unmount-on-exit
    ><Teleport :to="portalTarget ?? 'body'"
      ><Dialog.Backdrop class="backdrop" /><Dialog.Positioner class="positioner"
        ><Dialog.Content v-bind="$attrs" class="modal" :class="{ wide }"
          ><header class="row">
            <Dialog.Title>{{ title }}</Dialog.Title><Dialog.CloseTrigger
              class="icon"
              :disabled="busy"
              :aria-label="$t('关闭')"
              ><X
            /></Dialog.CloseTrigger>
          </header>
          <slot /></Dialog.Content></Dialog.Positioner></Teleport
  ></Dialog.Root>
</template>
