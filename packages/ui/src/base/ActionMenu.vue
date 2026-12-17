<script setup lang="ts">
import { Menu } from "@ark-ui/vue/menu";
import { MoreHorizontal } from "@lucide/vue";
defineProps<{ items: { value: string; label: string }[] }>();
const emit = defineEmits<{ select: [value: string] }>();
</script>
<template>
  <Menu.Root
    lazy-mount
    unmount-on-exit
    :positioning="{ placement: 'bottom-end' }"
    @select="emit('select', $event.value)"
  >
    <Menu.Trigger class="icon" :aria-label="$t('更多操作')"
      ><MoreHorizontal
    /></Menu.Trigger>
    <Teleport to="body">
      <Menu.Positioner class="pop"
        ><Menu.Content class="actions glass-menu"
          ><Menu.Item
            v-for="item in items"
            :key="item.value"
            :value="item.value"
            >{{ item.label }}</Menu.Item
          ></Menu.Content
        ></Menu.Positioner
      >
    </Teleport>
  </Menu.Root>
</template>
