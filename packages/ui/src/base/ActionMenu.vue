<script lang="ts">
import type { Component } from "vue";
export type ActionItem = {
  value: string;
  label: string;
  icon?: Component;
  disabled?: boolean;
  selected?: boolean;
  divider?: boolean;
  danger?: boolean;
};
</script>
<script setup lang="ts">
import { Menu } from "@ark-ui/vue/menu";
import { MoreHorizontal } from "@lucide/vue";
defineProps<{ items: ActionItem[] }>();
const emit = defineEmits<{
  select: [value: string];
  openChange: [open: boolean];
}>();
</script>
<template>
  <Menu.Root
    lazy-mount
    unmount-on-exit
    :positioning="{ placement: 'bottom-end' }"
    @open-change="emit('openChange', $event.open)"
    @select="emit('select', $event.value)"
  >
    <Menu.Trigger class="icon" :aria-label="$t('更多操作')"
      ><MoreHorizontal
    /></Menu.Trigger>
    <Teleport to="body">
      <Menu.Positioner class="pop">
        <Menu.Content class="actions glass-menu">
          <template v-for="item in items" :key="item.value">
            <Menu.Separator v-if="item.divider" class="action-divider" />
            <Menu.Item
              :value="item.value"
              :disabled="item.disabled"
              :class="{ danger: item.danger }"
            >
              <component
                v-if="item.icon"
                :is="item.icon"
                aria-hidden="true"
                :class="{ filled: item.selected }"
              />
              {{ item.label }}
            </Menu.Item>
          </template>
        </Menu.Content>
      </Menu.Positioner>
    </Teleport>
  </Menu.Root>
</template>
<style scoped>
.action-divider {
  width: auto;
  margin: 4px 6px;
  height: 1px;
  background: var(--line);
}
.actions [role="menuitem"] {
  gap: 10px;
}
.actions [role="menuitem"][data-disabled] {
  opacity: 0.55;
  cursor: default;
}
.actions [role="menuitem"].danger {
  color: #ffaaa7;
}
.actions svg {
  width: 17px;
  height: 17px;
  flex: none;
}
.actions .filled {
  color: #c5bcff;
  fill: currentColor;
}
.actions .lucide-heart.filled {
  color: #ff809b;
}
</style>
