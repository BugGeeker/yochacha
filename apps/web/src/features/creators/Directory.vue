<script setup lang="ts">
import { ChevronRight } from "@yochacha/ui";
import type { Creator } from "@yochacha/api-client";
defineProps<{ matches: Creator[]; studio?: string; byStudio?: boolean }>();
</script>
<template>
  <div class="directory">
    <RouterLink
      v-for="p in matches"
      :key="p.id"
      :to="
        byStudio
          ? { path: '/creators', query: { studio: p.id } }
          : { path: '/creators/' + p.id, query: { studio } }
      "
      class="row"
    >
      <span class="avatar" aria-hidden="true">{{ Array.from(p.name)[0] }}</span>
      <span class="truncate">{{ p.name }}</span>
      <small>{{
        $t("{count} 个作品集", { count: p.count })
      }}</small><ChevronRight />
    </RouterLink>
  </div>
</template>
