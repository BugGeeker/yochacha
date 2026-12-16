<script setup lang="ts">
import { computed, ref } from "vue";
import type { Creator } from "@yochacha/api-client";
import {
  Modal,
  CreatorField,
  Button,
  Check,
  Users,
  Plus,
  Search,
  X,
  ArrowUp,
  ArrowDown,
} from "@yochacha/ui";
import { directoryKey } from "../../shared/studio";
import ProfileAvatar from "./ProfileAvatar.vue";

const props = defineProps<{
  options: Creator[];
  disabled?: boolean;
  compact?: boolean;
  menuBoundary?: HTMLElement;
}>();
const model = defineModel<string[]>({ required: true });
const single = computed({
  get: () => model.value[0] ?? "",
  set: (name: string) => (model.value = name ? [name] : []),
});
const opened = ref(false),
  query = ref(""),
  selected = ref<string[]>([]);
const people = computed(
  () => new Map(props.options.map((p) => [directoryKey(p.name), p])),
);
const avatar = (name: string) =>
  people.value.get(directoryKey(name))?.profile.avatar;
const selectedKeys = computed(() => new Set(selected.value.map(directoryKey)));
const term = computed(() => query.value.trim());
const candidate = computed(
  () =>
    term.value &&
    !selectedKeys.value.has(directoryKey(term.value)) &&
    !people.value.has(directoryKey(term.value)),
);
const limit = ref(80);
const matches = computed(() => {
  const needle = term.value.toLowerCase();
  const names = props.options.filter(
    (p) =>
      !selectedKeys.value.has(directoryKey(p.name)) &&
      p.name.toLowerCase().includes(needle),
  );
  return names;
});
function open() {
  selected.value = model.value.map((n) => n.trim()).filter(Boolean);
  query.value = "";
  limit.value = 80;
  opened.value = true;
}
function add(name: string) {
  if (!name.trim() || selectedKeys.value.has(directoryKey(name))) return;
  selected.value.push(name.trim());
  query.value = "";
}
function move(index: number, by: number) {
  const [name] = selected.value.splice(index, 1);
  selected.value.splice(index + by, 0, name!);
}
function done() {
  model.value = selected.value.slice();
  opened.value = false;
}
</script>
<template>
  <div class="credits-field" :class="{ multiple: model.length > 1, compact }">
    <template v-if="model.length < 2">
      <CreatorField
        v-model="single"
        :options="options"
        :disabled="disabled"
        :compact="compact"
        :menu-boundary="menuBoundary"
      />
      <button
        type="button"
        class="multi-trigger"
        :title="$t('多人共创')"
        :aria-label="$t('多人共创')"
        :disabled="disabled"
        @click="open"
      >
        <Users /><span v-if="compact">{{ $t("多人共创") }}</span>
      </button>
    </template>
    <template v-else>
      <div class="credit-title">
        {{ $t("创作者") }} <small>{{ model.length }}</small>
        <button type="button" :disabled="disabled" @click="open">
          <Plus />{{ $t("添加创作者") }}
        </button>
      </div>
      <div class="credit-list">
        <span v-for="(name, i) in model" :key="name" class="credit-tag">
          <ProfileAvatar :name="name" :avatar="avatar(name)" />
          <span class="truncate" :title="name">{{ name }}</span>
          <button
            type="button"
            :disabled="disabled"
            :aria-label="$t('移除署名 {name}', { name })"
            @click="model = model.filter((_, index) => index !== i)"
          >
            <X />
          </button>
        </span>
      </div>
      <small v-if="!compact">{{
        $t("作品集会显示在每位创作者的主页。")
      }}</small>
    </template>
    <Modal v-if="opened" v-model:open="opened" :title="$t('选择创作者')">
      <div class="credit-picker" @keydown.stop>
        <div class="credit-search">
          <Search /><input
            type="search"
            v-model="query"
            :aria-label="$t('搜索创作者')"
            :placeholder="$t('搜索创作者')"
            autocomplete="off"
            @keydown.enter.prevent="
              !$event.isComposing &&
              add(people.get(directoryKey(term))?.name ?? term)
            "
          />
        </div>
        <div class="credit-options">
          <button
            v-if="candidate"
            type="button"
            class="credit-choice"
            @click="add(term)"
          >
            <Plus /><span class="truncate">{{
              $t("新建「{name}」", { name: term })
            }}</span>
          </button>
          <div
            v-for="(name, i) in selected"
            v-show="name.toLowerCase().includes(term.toLowerCase())"
            :key="name"
            class="credit-row"
          >
            <button
              type="button"
              class="credit-choice"
              aria-pressed="true"
              :title="name"
              @click="selected.splice(i, 1)"
            >
              <ProfileAvatar :name="name" :avatar="avatar(name)" /><span
                class="truncate"
                >{{ name }}</span
              ><i><Check /></i>
            </button>
            <template v-if="!term && selected.length > 1">
              <button
                type="button"
                class="icon"
                :aria-label="$t('上移') + ' ' + name"
                :disabled="!i"
                @click="move(i, -1)"
              >
                <ArrowUp />
              </button>
              <button
                type="button"
                class="icon"
                :aria-label="$t('下移') + ' ' + name"
                :disabled="i === selected.length - 1"
                @click="move(i, 1)"
              >
                <ArrowDown />
              </button>
            </template>
          </div>
          <button
            v-for="p in matches.slice(0, limit)"
            :key="p.id"
            type="button"
            class="credit-choice"
            :title="p.name"
            aria-pressed="false"
            @click="add(p.name)"
          >
            <ProfileAvatar :name="p.name" :avatar="p.profile.avatar" /><span
              class="truncate"
              >{{ p.name }}</span
            ><i />
          </button>
          <button
            v-if="matches.length > limit"
            type="button"
            class="credit-choice"
            @click="limit += 80"
          >
            {{ $t("显示更多创作者") }}
          </button>
        </div>
        <footer class="inline">
          <small>{{ $t("已选 {count} 位", { count: selected.length }) }}</small>
          <Button @click="opened = false">{{ $t("取消") }}</Button><Button
            variant="primary"
            @click="done"
            >{{ $t("完成") }}</Button
          >
        </footer>
      </div>
    </Modal>
  </div>
</template>
<style scoped>
.credits-field,
.credit-title,
.credit-title button,
.credit-list,
.credit-tag,
.credit-row,
.credit-choice,
.credit-search {
  display: flex;
  align-items: center;
  min-width: 0;
  gap: 6px;
}
.credits-field {
  flex: 1;
  align-items: end;
  gap: 3px;
}
.credits-field :deep(.creator-field) {
  flex: 1;
  min-width: 0;
}
.credits-field.compact {
  container-type: inline-size;
  gap: 8px;
}
.compact .multi-trigger {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: auto;
  min-width: var(--form-control-height);
  padding: 0 12px;
  border: 1px solid #393a43;
  background: #242529;
  color: #d2d3de;
  font-size: 13px;
}
.compact .multi-trigger:hover {
  background: #303138;
}
.compact .multi-trigger span {
  display: none;
}
@container (min-width: 295px) {
  .multi-trigger:lang(zh) span,
  .multi-trigger:lang(ko) span {
    display: inline;
  }
}
@container (min-width: 400px) {
  .compact .multi-trigger span {
    display: inline;
  }
}
.multi-trigger,
.credit-tag button {
  display: grid;
  place-items: center;
  flex: none;
  color: var(--muted);
  width: 34px;
  height: var(--form-control-height);
  border-radius: 8px;
}
.multi-trigger:hover,
.credit-tag button:hover {
  color: var(--fg);
  background: #ffffff0a;
}
.credits-field.multiple {
  display: grid;
  grid-column: 1/-1;
  gap: 6px;
  flex-basis: 100%;
}
.credit-title {
  font-size: 14px;
}
.credit-title button {
  color: var(--accent);
  margin-left: auto;
  font-size: 13px;
  min-height: 30px;
  gap: 3px;
}
.credit-list {
  flex-wrap: wrap;
}
.credit-tag {
  --portrait: 24px;
  max-width: 100%;
  padding: 4px 3px 4px 4px;
  background: #24252b;
  box-shadow: inset 0 0 0 1px #ffffff0e;
  border-radius: 22px;
  font-size: 13px;
  gap: 5px;
}
.credit-tag button {
  width: 23px;
  height: 24px;
}
.credit-tag svg {
  width: 14px;
  height: 14px;
}
.credit-picker {
  display: flex;
  flex-direction: column;
  min-height: 0;
  gap: 12px;
  --portrait: 32px;
}
.credit-search {
  position: relative;
}
.credit-search svg {
  position: absolute;
  left: 12px;
  color: var(--muted);
}
.credit-search input {
  padding-left: 38px;
  width: 100%;
}
.credit-options {
  max-height: min(46dvh, 420px);
  overflow: auto;
  overscroll-behavior: contain;
  min-height: 0;
}
.credit-choice {
  width: 100%;
  padding: 8px 5px;
  gap: 11px;
  font-size: 14px;
  min-height: 50px;
  border-radius: 8px;
}
.credit-choice:hover {
  background: #ffffff09;
}
.credit-choice i {
  flex: none;
  border-radius: 50%;
  display: grid;
  place-items: center;
  margin-left: auto;
  width: 20px;
  height: 20px;
  box-shadow: inset 0 0 0 1px #ffffff38;
}
.credit-choice[aria-pressed="true"] i {
  background: var(--button);
  color: white;
}
.credit-row {
  gap: 1px;
}
footer {
  justify-content: flex-end;
  border-top: 1px solid var(--line);
  padding-top: 14px;
}
footer small {
  margin-right: auto;
}
footer .btn {
  min-width: 76px;
}
@media (max-width: 870px), (pointer: coarse) {
  .multi-trigger,
  .credit-row .icon,
  footer .btn {
    min-width: 44px;
    min-height: 44px;
  }
  .credit-tag {
    gap: 4px;
    padding-right: 0;
  }
  .credit-tag button {
    width: 32px;
    height: 28px;
  }
  .credit-title button {
    min-height: 38px;
  }
}
@media (max-width: 640px) {
  :global(.positioner:has(.credit-picker)) {
    padding: 0;
    align-items: end;
  }
  :global(.modal:has(.credit-picker)) {
    width: 100%;
    border-radius: 18px 18px 0 0;
    max-height: 96dvh;
    padding: 18px 18px calc(16px + env(safe-area-inset-bottom));
  }
}
</style>
