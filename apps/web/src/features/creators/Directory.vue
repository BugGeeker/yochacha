<script setup lang="ts">
import { ChevronRight } from "@yochacha/ui";
import type { Creator } from "@yochacha/api-client";
defineProps<{ matches: Creator[] }>();
</script>
<template>
  <div class="directory">
    <RouterLink
      v-for="p in matches"
      :key="p.id"
      :to="'/creators/' + p.id"
      class="row"
    >
      <span class="avatar" aria-hidden="true">{{ Array.from(p.name)[0] }}</span>
      <span class="truncate">{{ p.name }}</span>
      <small>{{ p.count }} {{ $t("期") }}</small
      ><ChevronRight />
    </RouterLink>
  </div>
</template>
