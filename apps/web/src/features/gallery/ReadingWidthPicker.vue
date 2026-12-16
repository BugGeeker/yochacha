<script setup lang="ts">
import { nextTick, ref, watch } from "vue";
import { useDisclosure } from "@yochacha/hooks";
import { Check } from "@yochacha/ui";
import { readingWidths, type ReadingWidth } from "./readingWidth";

const width = defineModel<ReadingWidth>({ required: true });
const root = ref<HTMLElement>();
const trigger = ref<HTMLButtonElement>();
const { open, hide, toggle } = useDisclosure();

async function togglePanel(event: MouseEvent) {
  toggle();
  if (open.value && event.detail === 0) {
    await nextTick();
    root.value
      ?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')
      ?.focus();
  }
}
function moveFocus(event: KeyboardEvent, step: number) {
  const options = (event.currentTarget as HTMLElement).querySelectorAll(
    "button",
  );
  const index = Array.from(options).findIndex(
    (option) => option === event.target,
  );
  options[(index + step + options.length) % options.length]?.focus();
}
function outside(event: Event) {
  const target = event.target as Node;
  if (!root.value || root.value.contains(target)) return;
  // WebKit may focus the containing main element on a pointer press.
  if (event.type === "focusin" && target.contains(root.value)) return;
  hide();
}
function escape(event: KeyboardEvent) {
  if (event.key !== "Escape" || event.shiftKey) return;
  hide();
  trigger.value?.focus({ preventScroll: true });
}
watch(open, (shown, _, cleanup) => {
  if (!shown) return;
  document.addEventListener("pointerdown", outside, true);
  document.addEventListener("focusin", outside);
  document.addEventListener("keydown", escape);
  cleanup(() => {
    document.removeEventListener("pointerdown", outside, true);
    document.removeEventListener("focusin", outside);
    document.removeEventListener("keydown", escape);
  });
});
</script>
<template>
  <div ref="root" class="width-picker">
    <button
      ref="trigger"
      type="button"
      class="icon"
      :title="$t('阅读宽度')"
      :aria-label="$t('阅读宽度')"
      :aria-expanded="open"
      @click="togglePanel"
    >
      <svg
        width="19"
        height="19"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.75"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path
          d="M2 5v14M22 5v14M5.5 12h13M9 8.5 5.5 12 9 15.5M15 8.5l3.5 3.5-3.5 3.5"
        />
      </svg>
    </button>
    <div
      v-if="open"
      class="width-panel"
      role="group"
      :aria-label="$t('最大宽度')"
    >
      <div class="width-caption">{{ $t("最大宽度") }}</div>
      <div
        class="width-options"
        @keydown.up.left.exact.prevent="moveFocus($event, -1)"
        @keydown.down.right.exact.prevent="moveFocus($event, 1)"
      >
        <button
          v-for="(choice, index) in readingWidths"
          :key="choice.width"
          type="button"
          :aria-pressed="width === choice.width"
          :aria-label="$t(choice.label)"
          :aria-description="choice.width + ' px'"
          @click="width = choice.width"
        >
          <svg
            class="measure"
            width="22"
            height="16"
            viewBox="0 0 22 16"
            aria-hidden="true"
          >
            <path
              d="M1 1v14M21 1v14"
              stroke="currentColor"
              opacity=".55"
              stroke-linecap="round"
            />
            <rect
              :x="8 - index * 2.5"
              y="2"
              :width="6 + index * 5"
              height="12"
              rx="1.5"
              fill="currentColor"
            />
          </svg>
          <span>{{ $t(choice.label) }}</span>
          <span class="value">{{ choice.width }} px</span>
          <Check v-if="width === choice.width" aria-hidden="true" />
        </button>
      </div>
    </div>
  </div>
</template>
<style scoped>
.width-picker {
  position: relative;
  display: flex;
}
.icon[aria-expanded="true"] {
  color: var(--accent);
  background: #a9abff18;
}
.width-panel {
  position: absolute;
  top: calc(100% + 21px);
  left: 50%;
  translate: -50% 0;
  width: 224px;
  max-height: calc(100dvh - 80px);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 6px;
  border: 1px solid #ffffff18;
  border-radius: 14px;
  background: #1d1e22;
  box-shadow:
    inset 0 1px #ffffff06,
    0 3px 8px #08091229,
    0 12px 32px #08091252;
  transition: opacity var(--motion-press) var(--motion-out);
  @starting-style {
    opacity: 0;
  }
}
.width-caption {
  padding: 6px 11px 7px;
  color: var(--muted);
  font-size: 12px;
  line-height: 18px;
  font-weight: 500;
}
.width-options {
  display: grid;
  gap: 2px;
}
.width-options button {
  display: grid;
  grid-template-columns: 22px 1fr auto 16px;
  align-items: center;
  gap: 11px;
  min-height: 38px;
  padding: 0 11px;
  text-align: left;
  border-radius: 8px;
  font-size: 13px;
  transition:
    background-color 140ms,
    color 140ms;
}
.measure,
.value {
  color: var(--muted);
}
.value {
  font-variant-numeric: tabular-nums;
  font-size: 12px;
  white-space: nowrap;
}
.width-options button:hover {
  background: #ffffff0c;
}
.width-options button[aria-pressed="true"] {
  background: #a9abff17;
}
.width-options button[aria-pressed="true"] :is(.measure, .lucide) {
  color: var(--accent);
}
.width-options button[aria-pressed="true"] .value {
  color: #c3c4dc;
}
.width-options .lucide {
  width: 16px;
  height: 16px;
  stroke-width: 2;
}
.width-options button:focus-visible {
  outline-offset: -2px;
}
.width-options button:not(:disabled):active {
  background: #ffffff1a;
}
@media (pointer: coarse) {
  .width-options button {
    min-height: 44px;
  }
}
</style>
