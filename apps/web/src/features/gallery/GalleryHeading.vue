<script setup lang="ts">
import { issueLabel } from "../../shared/format";
import { Layers, LayoutGrid, UserRound } from "@yochacha/ui";
import { type Card } from "@yochacha/api-client";
defineProps<{ album?: Card; reading: boolean }>();
const emit = defineEmits<{ switch: [] }>();
</script>
<template>
  <header class="gallery-heading" :class="{ reading }">
    <div class="heading-bar">
      <div class="identity">
        <h1>{{ album?.title ?? $t("全部媒体") }}</h1>
        <div v-if="album" class="byline inline">
          <RouterLink
            v-if="album.creatorId"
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
      </div>
      <div class="view-controls">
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
.gallery-heading.reading {
  max-width: 920px;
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
  gap: 16px;
  flex-wrap: wrap;
  justify-content: flex-end;
  flex: 0 1 auto;
  --control-height: 38px;
}
.actions-group {
  gap: 7px;
}
.actions-group::before {
  content: "";
  height: 20px;
  width: 1px;
  background: var(--line);
  margin-right: 9px;
}
.actions-group :deep(.btn),
.actions-group :deep(.icon) {
  min-height: var(--control-height);
  gap: 6px;
  padding-inline: 12px;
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
  background: #191a1e;
  border: 1px solid var(--line);
  border-radius: 9px;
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
  background: #303137;
  box-shadow:
    0 1px 3px #0004,
    inset 0 1px #ffffff09;
  border-radius: 6px;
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
  color: var(--muted);
  font-size: 13px;
  white-space: nowrap;
  border-radius: 6px;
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
@media (pointer: coarse) {
  .view-controls {
    --control-height: 44px;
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
    justify-content: space-between;
    gap: 10px;
  }
  .actions-group::before {
    display: none;
  }
  .actions-group :deep(.btn) {
    min-width: 44px;
    padding-inline: 10px;
  }
  .actions-group {
    gap: 6px;
  }
}
@container (max-width:420px) {
  .view-switch {
    flex: 1 0 auto;
  }
  .view-switch button {
    padding-inline: 5px;
    gap: 4px;
  }
  .actions-group :deep(.btn svg) {
    display: none;
  }
  .actions-group :deep(.btn) {
    padding-inline: 11px;
  }
}
@container (max-width:345px) {
  .view-controls {
    gap: 8px;
  }
  .actions-group :deep(.btn) {
    padding-inline: 8px;
  }
}
@container (max-width:380px) {
  .actions-group {
    margin-left: auto;
  }
  .view-switch svg {
    display: none;
  }
}
@media (max-width: 600px) {
  .gallery-heading {
    margin-bottom: 16px;
  }
}
</style>
