<script setup lang="ts">
import { computed, ref, watch } from "vue";
import ProfileAvatar from "../creators/ProfileAvatar.vue";
import { issueLabel } from "../../shared/format";
import { ChevronRight, Layers, LayoutGrid, UserRound } from "@yochacha/ui";
import { type Card } from "@yochacha/api-client";
const props = defineProps<{ album?: Card; reading: boolean }>();
const credits = computed(() => props.album?.creators ?? []);
const expanded = ref(false);
watch(
  () => props.album?.id,
  () => (expanded.value = false),
);
const emit = defineEmits<{ switch: [] }>();
</script>
<template>
  <header class="gallery-heading" :class="{ reading }">
    <div class="heading-bar">
      <div class="identity">
        <h1>{{ album?.title ?? $t("全部媒体") }}</h1>
        <div v-if="album" class="byline inline">
          <RouterLink
            v-if="album.creatorId && credits.length < 2"
            class="truncate"
            :to="'/creators/' + album.creatorId"
            ><UserRound />{{ album.author }}</RouterLink
          >
          <RouterLink
            v-if="album.studioId"
            class="truncate"
            :to="{ path: '/creators', query: { studio: album.studioId } }"
            >{{ album.studio }}</RouterLink
          >
          <span v-if="album.issue">{{ issueLabel(album.issue) }}</span>
          <span>{{ $t("{count} 项作品", { count: album.count }) }}</span>
          <span v-if="album.grant">{{ $t("只读") }}</span>
        </div>
        <div v-if="credits.length > 1" class="coauthors" :class="{ expanded }">
          <RouterLink
            v-for="p in credits"
            :key="p.id"
            :to="'/creators/' + p.id"
            :title="p.name"
          >
            <ProfileAvatar :name="p.name" :avatar="p.avatar" />
            <span class="truncate">{{ p.name }}</span>
          </RouterLink>
          <button
            v-if="credits.length > 3"
            type="button"
            :aria-expanded="expanded"
            :aria-label="expanded ? $t('收起署名') : $t('创作者列表')"
            @click="expanded = !expanded"
          >
            <span v-if="expanded"><ChevronRight aria-hidden="true" /></span>
            <span v-else>+{{ credits.length - 3 }}</span>
          </button>
        </div>
      </div>
      <div class="view-controls tool-strip" :class="{ extended: album }">
        <div
          role="group"
          :aria-label="$t('浏览方式')"
          class="view-switch"
          :class="{ grid: !reading }"
        >
          <button :aria-pressed="reading" @click="!reading && emit('switch')">
            <Layers />{{ $t("连续阅读") }}
          </button>
          <button :aria-pressed="!reading" @click="reading && emit('switch')">
            <LayoutGrid />{{ $t("缩略图") }}
          </button>
        </div>
        <div class="actions-group"><slot /></div>
      </div>
    </div>
  </header>
</template>
<style scoped>
.gallery-heading {
  container-type: inline-size;
  margin: 0 auto 22px;
}
.coauthors {
  display: flex;
  align-items: center;
  gap: 4px 20px;
  flex-wrap: wrap;
  margin-top: 12px;
  --portrait: 32px;
}
.coauthors a {
  display: flex;
  gap: 7px;
  align-items: center;
  min-width: 0;
  max-width: 100%;
  min-height: 38px;
  font-size: 14px;
  text-decoration: none;
  color: var(--fg);
}
.coauthors a:hover,
.coauthors button {
  color: var(--accent);
}
.coauthors button {
  display: none;
}
.heading-bar:has(.coauthors) {
  align-items: flex-start;
}
.heading-bar:has(.coauthors) .identity {
  flex: 1;
}
.heading-bar:has(.coauthors) .view-controls {
  flex: none;
}
@container (max-width:680px) {
  .coauthors {
    position: relative;
    gap: 0 12px;
    --portrait: 28px;
    margin-top: 6px;
  }
  .coauthors:has(button) {
    padding-right: 48px;
  }
  .coauthors a {
    min-height: 44px;
    font-size: 13px;
    gap: 5px;
    max-width: calc((100% - 24px) / 3);
  }
  .coauthors:not(:has(a:nth-child(3))) a {
    max-width: calc((100% - 12px) / 2);
  }
  .coauthors:not(.expanded) a:nth-child(n + 4) {
    display: none;
  }
  .coauthors.expanded a {
    max-width: 100%;
  }
  .coauthors button {
    display: grid;
    place-items: center;
    position: absolute;
    right: 0;
    top: 0;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    font-size: 13px;
    font-weight: 500;
  }
  .coauthors button span {
    display: grid;
    place-items: center;
    min-width: 30px;
    height: 30px;
    padding-inline: 5px;
    border-radius: 18px;
    background: #25262f;
  }
  .coauthors button:is(:hover, :focus-visible) span {
    background: #303138;
  }
  .coauthors button svg {
    transform: rotate(-90deg);
    width: 16px;
    height: 16px;
  }
  .heading-bar:has(.coauthors) {
    align-items: stretch;
    gap: 10px;
  }
}
@container (max-width:420px) {
  .coauthors:has(button) a {
    min-width: calc((100% - 24px) / 3);
  }
}
.gallery-heading.reading {
  max-width: var(--reading-width, none);
}
.heading-bar,
.view-controls,
.actions-group,
.view-switch button,
.byline,
.byline span {
  display: flex;
  align-items: center;
}
.heading-bar {
  justify-content: space-between;
  gap: 22px;
}
.identity {
  min-width: 0;
}
.identity h1 {
  font-size: 23px;
  overflow-wrap: anywhere;
  text-wrap: pretty;
}
.byline {
  margin-top: 6px;
  gap: 0;
  min-width: 0;
  color: var(--muted);
  font-size: 13px;
}
.byline a {
  color: inherit;
  text-decoration: none;
  min-width: 0;
}
.byline a + a {
  margin-left: 10px;
}
.byline a:hover {
  color: var(--accent);
}
.byline svg {
  vertical-align: -2px;
  width: 14px;
  height: 14px;
  margin-right: 5px;
}
.byline span {
  flex-shrink: 0;
  white-space: nowrap;
}
.byline span:not(:first-child)::before {
  content: "";
  width: 3px;
  height: 3px;
  background: #696b74;
  border-radius: 50%;
  margin-inline: 10px;
}
.view-controls {
  gap: 5px;
  flex: none;
  width: fit-content;
  max-width: 100%;
  --control-height: 38px;
}
.actions-group {
  gap: 1px;
}
.actions-group :deep(.favorite-actions button) {
  width: var(--control-height);
  height: var(--control-height);
}
.actions-group::before {
  content: "";
  height: 20px;
  width: 1px;
  background: var(--glass-divider);
  margin-right: 4px;
}
.actions-group :deep(.btn),
.actions-group :deep(.icon) {
  min-height: var(--control-height);
  gap: 6px;
  padding-inline: 10px;
}
.actions-group :deep(.btn svg) {
  width: 15px;
  height: 15px;
}
.view-switch {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  position: relative;
  isolation: isolate;
  border-radius: var(--radius-pill);
  padding: 3px;
}
.view-switch::before {
  content: "";
  position: absolute;
  z-index: -1;
  top: 3px;
  bottom: 3px;
  left: 3px;
  width: calc(50% - 3px);
  background: var(--surface-selected);
  box-shadow:
    0 1px 3px #0004,
    inset 0 1px #ffffff09;
  border-radius: var(--radius-pill);
  transition: transform 0.22s var(--motion-out);
}
.view-switch.grid::before {
  transform: translateX(100%);
}
.view-switch button {
  justify-content: center;
  min-height: calc(var(--control-height) - 8px);
  gap: 6px;
  padding: 0 10px;
  color: #c8cbd4;
  font-size: 13px;
  white-space: nowrap;
  border-radius: var(--radius-pill);
  transition:
    color 0.14s,
    transform 0.12s;
}
.view-switch button:is([aria-pressed="true"], :hover) {
  color: var(--fg);
}
.view-switch button:active {
  transform: scale(0.97);
}
.view-switch svg {
  width: 15px;
  height: 15px;
}
@media (pointer: coarse), (max-width: 870px) {
  .view-controls {
    --control-height: 44px;
  }
  .view-switch button {
    min-height: 44px;
    margin-block: -3px;
  }
}
@container (max-width:680px) {
  .heading-bar {
    flex-direction: column;
    align-items: stretch;
    gap: 16px;
  }
  .identity h1 {
    font-size: 21px;
  }
  .view-controls {
    --control-height: 44px;
    flex-wrap: wrap;
    padding-block: 0;
  }
  .view-switch button {
    min-height: 44px;
    margin-block: -3px;
  }
  .actions-group :deep(.btn),
  .actions-group :deep(.icon) {
    min-width: 44px;
    padding-inline: 8px;
  }
}
@container (max-width: 520px) {
  .view-switch button {
    padding-inline: 6px;
  }
  .actions-group :deep(.btn svg) {
    display: none;
  }
  .extended .view-switch svg {
    display: none;
  }
  /* Separate long groups when the translated labels need two lines. */
  .extended.tool-strip {
    padding: 0;
    background: none;
    border-radius: 0;
    box-shadow: none;
  }
  .extended .actions-group::before {
    display: none;
  }
  .extended > div {
    background: var(--glass);
    border-radius: var(--radius-pill);
    box-shadow: inset 0 0 0 1px var(--glass-edge);
    padding-inline: 4px;
  }
}
@container (max-width: 380px) {
  .extended > div {
    padding-inline: 2px;
  }
  .extended .actions-group,
  .extended :deep(.favorite-actions) {
    gap: 0;
  }
  .extended .view-switch button {
    padding-inline: 5px;
    font-size: 12px;
  }
  .view-switch svg {
    display: none;
  }
  /* Let long labels take their natural widths instead of reserving
     two equal segments and wrapping the filter onto a second line. */
  .view-switch {
    display: flex;
    padding-inline: 0;
  }
  .view-switch::before {
    display: none;
  }
  .view-switch button {
    min-width: 44px;
    padding-inline: 9px;
  }
  .view-switch:lang(en) button {
    padding-inline: 6px;
    font-size: 12px;
  }
  .view-switch button[aria-pressed="true"] {
    background: var(--surface-selected) padding-box;
    border-block: 3px solid transparent;
  }
  .view-controls:not(.extended) {
    padding-inline: 4px;
    gap: 5px;
  }
  .actions-group::before {
    margin-right: 0;
  }
}
@media (max-width: 600px) {
  .gallery-heading {
    margin-bottom: 16px;
  }
}
</style>
