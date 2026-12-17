<script setup lang="ts">
import { ChevronRight } from "@yochacha/ui";
import type { Creator } from "@yochacha/api-client";
import { picture, position } from "./photos";
import ProfileAvatar from "./ProfileAvatar.vue";
defineProps<{
  matches: Creator[];
  studio?: string;
  byStudio: boolean;
  cards: boolean;
}>();
function unavailable(event: Event) {
  (event.target as HTMLImageElement).hidden = true;
}
</script>
<template>
  <div class="directory" :class="{ cards }">
    <RouterLink
      v-for="p in matches"
      :key="p.id"
      :title="p.name"
      :to="
        byStudio
          ? { path: '/creators', query: { studio: p.id } }
          : { path: '/creators/' + p.id, query: { studio } }
      "
    >
      <template v-if="cards && p.profile.background">
        <img
          class="backdrop-photo"
          :key="p.profile.background.id"
          :src="picture(p.profile.background, true)!.src"
          alt=""
          loading="lazy"
          decoding="async"
          :style="position(p.profile.background)"
          @error="unavailable"
        />
      </template>
      <ProfileAvatar
        :name="p.name"
        :studio="byStudio"
        :photo="picture(p.profile.avatar)"
      />
      <span class="info"
        ><span class="truncate">{{ p.name }}</span>
        <small
          ><template v-if="byStudio"
            >{{
              $t("{count} 位创作者", { count: p.profile.related })
            }}
            · </template
          >{{ $t("{count} 个作品集", { count: p.count }) }}</small
        ></span
      >
      <ChevronRight />
    </RouterLink>
  </div>
</template>
<style scoped>
.directory {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 295px), 1fr));
  gap: 16px;
}
.directory a {
  display: flex;
  position: relative;
  align-items: center;
  gap: 15px;
  min-width: 0;
  overflow: hidden;
  padding: 16px 18px;
  border-radius: var(--radius-card);
  background: var(--surface-card);
  box-shadow: inset 0 0 0 1px var(--line);
  color: inherit;
  text-decoration: none;
  transition: background-color 0.18s;
}
.directory a:hover {
  background: var(--surface-hover);
}
.info {
  display: grid;
  gap: 3px;
  min-width: 0;
  overflow-wrap: anywhere;
}
.truncate {
  font-size: 16px;
  font-weight: 550;
}
small {
  color: var(--muted);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
.directory a > svg {
  margin-left: auto;
  color: #9698a3;
  flex: none;
}
.cards a {
  min-height: 168px;
  align-items: end;
  padding: 21px;
  isolation: isolate;
  background: var(--glass-sidebar);
  color: white;
}
.cards a:before,
.backdrop-photo {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  z-index: -2;
}
.cards a:before {
  content: "";
  z-index: -1;
  background: linear-gradient(
    10deg,
    #090a0ff5 0%,
    #0b0c11b5 34%,
    #10101708 85%
  );
}
.cards .info {
  margin-bottom: 2px;
  text-shadow: 0 1px 4px #0007;
}
.cards small,
.cards a > svg {
  color: #eeeff4;
}
.cards .truncate {
  font-size: 18px;
}
.cards a > svg {
  margin-bottom: 16px;
}
.cards :deep(.profile-avatar) {
  box-shadow:
    0 0 0 2px #ffffff59,
    0 3px 10px #0003;
}
@media (prefers-reduced-motion: no-preference) {
  .backdrop-photo {
    transition: transform 0.32s;
  }
  .cards a:hover .backdrop-photo {
    transform: scale(1.04);
  }
}
@media (max-width: 640px) {
  .directory {
    grid-template-columns: 1fr;
    gap: 10px;
    --portrait: 49px;
  }
  .directory a {
    padding: 13px 15px;
    gap: 13px;
  }
  .cards a {
    min-height: 132px;
    padding: 16px 18px;
  }
  .cards .truncate {
    font-size: 17px;
  }
}
</style>
