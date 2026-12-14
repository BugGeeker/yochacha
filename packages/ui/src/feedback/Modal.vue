<script setup lang="ts">
import { Dialog } from "@ark-ui/vue/dialog";
import { X } from "@lucide/vue";
defineProps<{ title: string; wide?: boolean }>();
const open = defineModel<boolean>("open", { required: true });
</script>
<template>
  <Dialog.Root v-model:open="open" lazy-mount unmount-on-exit
    ><Teleport to="body"
      ><Dialog.Backdrop class="backdrop" /><Dialog.Positioner class="positioner"
        ><Dialog.Content class="modal" :class="{ wide }"
          ><header class="row">
            <Dialog.Title>{{ title }}</Dialog.Title><Dialog.CloseTrigger
              class="icon"
              :aria-label="$t('关闭')"
              ><X
            /></Dialog.CloseTrigger>
          </header>
          <slot /></Dialog.Content></Dialog.Positioner></Teleport
  ></Dialog.Root>
</template>
