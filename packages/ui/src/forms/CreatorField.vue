<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from "vue";
import { Check, ChevronDown, CornerDownLeft, Plus, Minus } from "@lucide/vue";
import {
  ComboboxRoot,
  ComboboxAnchor,
  ComboboxInput,
  ComboboxTrigger,
  ComboboxContent,
  ComboboxViewport,
  ComboboxItem,
  ComboboxItemIndicator,
} from "reka-ui";

type Creator = { name: string; count: number };
const props = defineProps<{
  options: readonly Creator[];
  compact?: boolean;
  menuBoundary?: HTMLElement;
  studio?: boolean;
  tags?: readonly string[];
  sorting?: boolean;
  disabled?: boolean;
}>();
const emit = defineEmits<{ pick: [name: string] }>();
const model = defineModel<string>({ required: true });
const id = useId();
const open = ref(false);
const query = ref("");
const normalized = (s: string) => s.trim().normalize("NFKC").toLowerCase();
// Directory names use SQLite NOCASE. Search can match more broadly.
const nameKey = (name: string) =>
  name.trim().replace(/[A-Z]/g, (s) => s.toLowerCase());
const chosen = computed(() => new Set(props.tags?.map(nameKey)));
const available = computed(() =>
  props.tags
    ? props.options.filter((o) => !chosen.value.has(nameKey(o.name)))
    : props.options,
);
const duplicate = computed(() => chosen.value.has(nameKey(model.value.trim())));
const matches = computed(() => {
  const needle = normalized(query.value);
  if (!needle) return available.value;
  const prefix: Creator[] = [],
    rest: Creator[] = [];
  for (const option of available.value) {
    const index = normalized(option.name).indexOf(needle);
    if (index === 0) prefix.push(option);
    else if (index > 0) rest.push(option);
  }
  return [...prefix, ...rest];
});
const newName = computed(() => {
  const name = model.value.trim();
  const key = nameKey(name);
  return name &&
    !duplicate.value &&
    !props.options.some((o) => nameKey(o.name) === key)
    ? name
    : "";
});
const suggestions = computed(() => {
  if (!newName.value) return matches.value;
  const create = { name: newName.value };
  return props.tags ? [create, ...matches.value] : [...matches.value, create];
});
function toggle(value: boolean) {
  open.value = value;
  if (!value && !props.tags) query.value = "";
}
// 弹窗会在 document 捕获阶段处理 Esc，先收起当前下拉列表。
watch(open, (shown, _, cleanup) => {
  if (!shown) return;
  function escape(e: KeyboardEvent) {
    if (e.key !== "Escape" || e.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    if (props.tags) input("");
    toggle(false);
  }
  window.addEventListener("keydown", escape, true);
  cleanup(() => window.removeEventListener("keydown", escape, true));
});
function enterTag(e: KeyboardEvent) {
  if (!props.tags || !(e.target instanceof HTMLInputElement)) return;
  if (e.isComposing || e.keyCode === 229) {
    e.stopPropagation();
    return;
  }
  // Leave an explicitly highlighted suggestion to the combobox.
  if (
    open.value &&
    !duplicate.value &&
    e.target.getAttribute("aria-activedescendant")
  )
    return;
  e.preventDefault();
  e.stopPropagation();
  const name = model.value.trim();
  if (name)
    select(
      available.value.find((o) => nameKey(o.name) === nameKey(name))?.name ??
        name,
    );
}
function enter(e: KeyboardEvent) {
  if (props.tags) return;
  if (!open.value || e.defaultPrevented || e.isComposing || e.keyCode === 229)
    return;
  e.preventDefault();
  if (query.value.trim()) model.value = matches.value[0]?.name ?? newName.value;
  toggle(false);
}
function input(value: string) {
  model.value = value;
  query.value = value;
}
function select(value: unknown) {
  if (props.disabled || props.sorting) return;
  if (props.tags && typeof value === "string") {
    emit("pick", value);
    input("");
    toggle(false);
    void nextTick(() => {
      const field = document.getElementById(id);
      field?.focus({ preventScroll: true });
      field?.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
    return;
  }
  if (value === -1) model.value = "";
  else if (typeof value === "string") model.value = value;
}
</script>

<template>
  <div
    class="field creator-field"
    :class="{ compact, tokenized: tags }"
    @keydown.enter="enter"
    @keydown.enter.capture="enterTag"
  >
    <div v-if="tags" class="creator-heading">
      <label :for="id">{{ $t("创作者") }}</label><slot name="actions" />
    </div>
    <label v-else-if="!compact" :for="id">{{
      studio ? $t("厂牌（可选）") : $t("创作者（可选）")
    }}</label>
    <ComboboxRoot
      :open="open"
      :model-value="tags || newName ? null : model.trim() || -1"
      :disabled="disabled"
      :open-on-click="!sorting"
      ignore-filter
      :reset-search-term-on-blur="false"
      :reset-search-term-on-select="false"
      @update:open="toggle"
      @update:model-value="select"
    >
      <ComboboxAnchor class="creator-anchor">
        <slot name="tags" />
        <ComboboxInput
          v-show="!sorting"
          :id="id"
          :model-value="model"
          :aria-label="
            tags && !compact
              ? $t('创作者（可选）')
              : compact
                ? studio
                  ? $t('厂牌')
                  : $t('创作者')
                : undefined
          "
          :placeholder="
            tags?.length
              ? $t('继续添加')
              : studio
                ? $t('厂牌（可选）')
                : $t('选择或输入姓名')
          "
          :focus-on-open="false"
          autocomplete="off"
          autocapitalize="off"
          :spellcheck="false"
          @update:model-value="input"
        />
        <ComboboxTrigger
          v-show="!sorting"
          class="creator-trigger"
          :aria-label="studio ? $t('选择厂牌') : $t('选择创作者')"
        >
          <ChevronDown aria-hidden="true" />
        </ComboboxTrigger>
      </ComboboxAnchor>
      <ComboboxContent
        position="popper"
        update-position-strategy="always"
        align="start"
        :side-offset="6"
        :collision-boundary="menuBoundary"
        :collision-padding="menuBoundary ? 4 : 10"
        hide-when-detached
        class="creator-menu"
        :aria-label="studio ? $t('厂牌列表') : $t('创作者列表')"
      >
        <ComboboxViewport class="creator-list">
          <ComboboxItem
            v-for="option in suggestions"
            :key="option.name"
            :value="option.name"
            :text-value="option.name"
            :aria-label="'count' in option ? option.name : undefined"
            class="creator-option"
            :class="{ create: !('count' in option) }"
          >
            <template v-if="'count' in option">
              <span>{{ option.name }}</span>
              <small>{{
                $t("{count} 个作品集", { count: option.count })
              }}</small>
              <ComboboxItemIndicator
                ><Check aria-hidden="true"
              /></ComboboxItemIndicator>
            </template>
            <template v-else>
              <Plus aria-hidden="true" /><span>{{
                $t("新建「{name}」", { name: option.name })
              }}</span>
              <CornerDownLeft
                v-if="tags"
                class="return-icon"
                aria-hidden="true"
              />
            </template>
          </ComboboxItem>
          <ComboboxItem
            v-if="!tags && !query.trim() && model"
            :value="-1"
            class="creator-option clear"
          >
            <Minus aria-hidden="true" /><span>{{
              studio ? $t("未指定厂牌") : $t("不指定创作者")
            }}</span>
          </ComboboxItem>
          <p v-if="!matches.length && !newName" class="creator-hint">
            {{
              duplicate
                ? $t("该创作者已添加")
                : studio
                  ? $t("输入名称即可新建厂牌")
                  : $t("输入姓名即可新建创作者")
            }}
          </p>
        </ComboboxViewport>
      </ComboboxContent>
    </ComboboxRoot>
  </div>
</template>
<style>
.creator-field,
.creator-field > div {
  min-width: 0;
}
.creator-field.compact {
  width: 100%;
  flex: 1 1 100%;
}
.creator-anchor {
  position: relative;
}
.creator-field .creator-anchor input {
  height: var(--form-control-height);
  padding: 0 36px 0 12px;
  text-overflow: ellipsis;
  outline: none;
  transition:
    border-color 150ms,
    box-shadow 150ms;
}
.creator-field .creator-anchor:focus-within input,
.creator-field .creator-anchor input[aria-expanded="true"] {
  border-color: #898bf4;
  box-shadow: 0 0 0 2px #898bf42b;
}
.creator-trigger {
  position: absolute;
  inset: 0 0 0 auto;
  width: 36px;
  display: grid;
  place-items: center;
  color: var(--muted);
}
.creator-trigger svg {
  transition: transform 180ms var(--motion-out);
}
.creator-trigger[data-state="open"] svg {
  transform: rotate(180deg);
  color: var(--accent);
}
.creator-menu {
  z-index: 51;
  width: max(212px, var(--reka-combobox-trigger-width));
  max-width: min(
    calc(100vw - 20px),
    var(--reka-combobox-content-available-width)
  );
  max-height: min(280px, 42dvh, var(--reka-combobox-content-available-height));
  overflow: hidden;
  padding: 4px;
  border-radius: 10px;
  border: 1px solid #ffffff20;
  background: #202125;
  color: var(--fg);
  box-shadow: 0 10px 32px #0007;
  transform-origin: var(--reka-combobox-content-transform-origin);
  animation: yo-open-menu 160ms var(--motion-out);
}
.creator-field.compact .creator-menu {
  width: max(290px, var(--reka-combobox-trigger-width));
}
.creator-list {
  overscroll-behavior: contain;
}
.creator-option,
.creator-hint {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 36px;
  padding: 7px 10px;
  font-size: 13px;
  border-radius: 6px;
}
.creator-option {
  cursor: pointer;
  user-select: none;
  outline: none;
}
.creator-option > span:first-child,
.creator-option.create > span {
  min-width: 0;
  overflow-wrap: anywhere;
  flex: 1;
}
.creator-option small {
  font-size: 12px;
  white-space: nowrap;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}
.creator-option svg {
  width: 15px;
  height: 15px;
  display: block;
  flex: none;
}
.creator-option[data-highlighted] {
  background: #34353d;
}
.creator-option[data-state="checked"],
.creator-option.create {
  color: #bebfff;
}
.creator-option.clear {
  color: #c0c1ca;
}
@media (pointer: coarse), (max-width: 850px) {
  .creator-field .creator-anchor input {
    padding-right: 44px;
    font-size: 16px;
  }
  .creator-trigger {
    width: 44px;
  }
  .creator-option {
    min-height: 44px;
    font-size: 14px;
  }
}

.creator-field.tokenized {
  display: grid;
  gap: 7px;
  grid-template-columns: minmax(0, 1fr);
}
.creator-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 18px;
  color: #c8c9d1;
  font-size: 13px;
}
.creator-heading label {
  color: inherit;
  font-size: inherit;
}
.tokenized .creator-anchor {
  display: flex;
  position: relative;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
  min-height: var(--form-control-height);
  padding: 6px 36px 6px 7px;
  background: #111216;
  border: 1px solid #393a43;
  border-radius: 8px;
  transition:
    border-color 0.15s,
    box-shadow 0.15s;
}
.tokenized .creator-anchor:focus-within,
.tokenized .creator-anchor:has(input[aria-expanded="true"]) {
  border-color: #898bf4;
  box-shadow: 0 0 0 2px #898bf42b;
}
.creator-field.tokenized .creator-anchor input[type="text"] {
  scroll-margin-block: 18px;
  width: 0;
  min-width: 0;
  max-width: 100%;
  flex: 1 0 72px;
  height: 29px;
  min-height: 0;
  padding: 0 3px;
  font-size: 14px;
  background: transparent;
  border: 0;
  border-radius: 0;
  box-shadow: none;
  caret-color: #bcbcff;
}
.tokenized .creator-trigger {
  height: calc(var(--form-control-height) - 2px);
}
.creator-field.tokenized .creator-menu {
  width: var(--reka-combobox-trigger-width);
}
.creator-option.create .return-icon {
  color: #aaabb9;
}
@media (max-width: 870px), (pointer: coarse) {
  .tokenized .creator-anchor {
    padding: 5px 32px 5px 6px;
  }
  .creator-field.tokenized .creator-anchor input[type="text"] {
    height: 32px;
    font-size: 16px;
    flex-basis: 84px;
  }
  .creator-option.create .return-icon {
    display: none;
  }
}
</style>
