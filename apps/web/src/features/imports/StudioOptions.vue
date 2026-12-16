<script setup lang="ts">
import { nextTick } from "vue";
import { ChevronRight } from "@yochacha/ui";

const expanded = defineModel<boolean>("expanded", { required: true });
const recognize = defineModel<boolean>("recognize", { required: true });

async function toggle(event: MouseEvent) {
  const trigger = event.currentTarget as HTMLButtonElement;
  expanded.value = !expanded.value;
  await nextTick();
  if (expanded.value) trigger.scrollIntoView({ block: "start" });
}
</script>

<template>
  <button
    class="studio-options inline"
    :aria-expanded="expanded"
    @click="toggle"
  >
    <ChevronRight />{{ $t("厂牌与期号") }}
    <small v-if="recognize">{{ $t("按目录识别") }}</small>
  </button>
  <template v-if="expanded">
    <label class="inline">
      <input type="checkbox" v-model="recognize" />
      {{ $t("按目录识别厂牌 / 创作者 / 作品集和期号") }}
    </label>
    <slot />
  </template>
</template>

<style scoped>
.studio-options {
  justify-self: start;
  color: #b8bac6;
  font-size: 13px;
  min-height: 44px;
  gap: 6px;
}
.studio-options:hover {
  color: var(--fg);
}
.studio-options[aria-expanded="true"] svg {
  transform: rotate(90deg);
}
</style>
