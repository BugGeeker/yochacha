<script setup lang="ts">
import { ref, watch } from "vue";
import { CreatorField } from "@yochacha/ui";
import { getGallery, type Studio } from "@yochacha/api-client";
import { studioInput } from "../../shared/studio";

const props = defineProps<{
  studios: Studio[];
  issue: string;
  collection?: string;
  disabled?: boolean;
  inline?: boolean;
}>();
const name = defineModel<string>({ required: true });
const expanded = ref(!!name.value);
const duplicate = ref(false);
watch(
  () => [name.value, props.issue, props.studios],
  (_, __, cleanup) => {
    duplicate.value = false;
    const { studioId } = studioInput(name.value, props.studios);
    const issue = Number(props.issue);
    if (
      !studioId ||
      !Number.isInteger(issue) ||
      issue <= 0 ||
      issue > 4294967295
    )
      return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const { items } = await getGallery(
          { query: { studioId, issue } },
          controller.signal,
        );
        if (!controller.signal.aborted)
          duplicate.value = items.some((c) => c.id !== props.collection);
      } catch {
        /* A duplicate hint is optional and must not block saving. */
      }
    }, 250);
    cleanup(() => {
      clearTimeout(timer);
      controller.abort();
    });
  },
  { immediate: true },
);
</script>
<template>
  <component
    :is="inline ? 'div' : 'details'"
    class="studio-details"
    :open="expanded"
    @toggle="expanded = ($event.target as HTMLDetailsElement).open"
  >
    <summary v-if="!inline">
      {{ $t("更多资料") }} · {{ name || $t("厂牌") }}
    </summary>
    <CreatorField
      v-if="inline || expanded"
      studio
      v-model="name"
      :options="studios"
      :disabled="disabled"
    />
    <small v-if="duplicate">{{
      $t("该厂牌已有相同期号的作品集，仍可保存。")
    }}</small>
  </component>
</template>
<style scoped>
.studio-details {
  min-width: 0;
}
summary {
  cursor: pointer;
  font-size: 13px;
  color: var(--muted);
  overflow-wrap: anywhere;
}
summary:hover {
  color: var(--fg);
}
details[open] summary {
  margin-bottom: 10px;
}
</style>
