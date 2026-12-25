<script setup lang="ts">
import { computed } from "vue";
import type { Card, Collection } from "@yochacha/api-client";
import {
  ActionMenu,
  type ActionItem,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  Button,
  CheckBoxField,
  CircleHelp,
  CircleMinus,
  FolderInput,
  Images,
  Popover,
  SelectField,
  Upload,
  X,
} from "@yochacha/ui";
import { translate } from "../../locale";
import CollectionDownload from "./CollectionDownload.vue";

const props = defineProps<{
  id: string;
  total: number;
  chosen: Card[];
  all: boolean;
  disabled: boolean;
}>();
const orderMode = defineModel<Collection["orderMode"]>("orderMode", {
  required: true,
});
const downloading = defineModel<boolean>("downloading", { required: true });
const picking = defineModel<boolean>("picking", { required: true });
const emit = defineEmits<{
  upload: [];
  toggleAll: [];
  clear: [];
  step: [delta: -1 | 1];
  cover: [id: string];
  move: [];
  remove: [];
}>();
const count = computed(() => props.chosen.length);
const sortOptions = computed(
  () =>
    [
      { value: "manual", label: translate("手动排序") },
      { value: "global", label: translate("跟随全局") },
      { value: "original", label: translate("恢复原序") },
    ] as const,
);

const extraActions = computed<ActionItem[]>(() => {
  const disabled = props.disabled || props.all;
  const actions: ActionItem[] = [
    { value: "up", label: translate("前移一位"), icon: ArrowUp, disabled },
    { value: "down", label: translate("后移一位"), icon: ArrowDown, disabled },
  ];
  if (count.value === 1)
    actions.push({
      value: "cover",
      label: translate("设为封面"),
      icon: Images,
      disabled: props.disabled,
    });
  actions.push({
    value: "remove",
    label: translate("从作品集移出"),
    icon: CircleMinus,
    danger: true,
    divider: true,
    disabled: props.disabled,
  });
  return actions;
});
function runAction(value: string) {
  if (props.disabled || !count.value) return;
  if (value === "cover" && count.value === 1)
    emit("cover", props.chosen[0]!.id);
  else if (value === "remove") emit("remove");
  else if (value === "up" && !props.all) emit("step", -1);
  else if (value === "down" && !props.all) emit("step", 1);
}
</script>
<template>
  <div class="workbar" :class="{ selecting: count, picking }">
    <h2 class="works-title">
      {{ $t("作品") }} <small>{{ total }}</small>
    </h2>
    <template v-if="picking">
      <span class="hint">{{ $t("点击作品设为封面") }}</span>
      <Button variant="ghost" @click="picking = false"
        ><X />{{ $t("取消选图") }}</Button
      >
    </template>
    <template v-else>
      <CheckBoxField
        v-if="total"
        class="all"
        :model-value="all"
        :indeterminate="!!count && !all"
        :disabled="disabled"
        :aria-label="$t('全选')"
        :label="$t('全选')"
        @update:model-value="emit('toggleAll')"
      />
      <template v-if="count">
        <button
          class="selected"
          :title="$t('已选 {count} 项', { count })"
          :disabled="disabled"
          @click="emit('clear')"
        >
          <span>{{ $t("已选 {count} 项", { count }) }}</span><X
            aria-hidden="true"
          />
        </button>
        <div class="batch">
          <button
            class="icon wide"
            :aria-label="$t('上移')"
            :title="$t('前移一位')"
            :disabled="disabled || all"
            @click="runAction('up')"
          >
            <ArrowUp />
          </button>
          <button
            class="icon wide"
            :aria-label="$t('下移')"
            :title="$t('后移一位')"
            :disabled="disabled || all"
            @click="runAction('down')"
          >
            <ArrowDown />
          </button>
          <span class="divider wide"></span>
          <Button
            v-if="count === 1"
            class="wide"
            variant="ghost"
            :disabled="disabled"
            :aria-label="$t('设为封面')"
            :title="$t('设为封面')"
            @click="runAction('cover')"
            ><Images /><span>{{ $t("设为封面") }}</span></Button
          >
          <Button
            variant="ghost"
            :disabled="disabled"
            :aria-label="$t('移动到…')"
            :title="$t('移动到…')"
            @click="emit('move')"
            ><FolderInput /><span>{{ $t("移动到…") }}</span></Button
          >
          <CollectionDownload
            v-model:open="downloading"
            :id="id"
            :cards="chosen"
            :disabled="disabled"
          />
          <span class="divider wide"></span>
          <Button
            class="wide remove"
            variant="ghost"
            :disabled="disabled"
            :aria-label="$t('移出')"
            :title="$t('从作品集移出')"
            @click="runAction('remove')"
            ><CircleMinus /><span>{{ $t("移出") }}</span></Button
          >
          <div class="more">
            <ActionMenu :items="extraActions" @select="runAction" />
          </div>
        </div>
      </template>
      <div class="regular" v-else-if="total">
        <Popover.Root
          lazy-mount
          unmount-on-exit
          :positioning="{ placement: 'bottom-end' }"
        >
          <Popover.Trigger class="help" :aria-label="$t('操作说明')"
            ><CircleHelp /><span>{{ $t("操作说明") }}</span></Popover.Trigger
          >
          <Teleport to="body">
            <Popover.Positioner class="pop">
              <Popover.Content class="tips glass-menu">
                <Popover.Title class="title">{{
                  $t("操作说明")
                }}</Popover.Title>
                <Popover.Description>
                  <span class="mouse">{{
                    $t("单击预览，拖动排序，按住 Shift 连选")
                  }}</span>
                  <span class="touch">{{ $t("轻点预览，长按拖动排序") }}</span>
                  <span class="mouse">{{
                    $t("勾选左上角可多选，按 Esc 清除选择。")
                  }}</span>
                </Popover.Description>
              </Popover.Content>
            </Popover.Positioner>
          </Teleport>
        </Popover.Root>
        <span class="divider"></span>
        <SelectField
          :label="$t('排序方式')"
          :options="sortOptions"
          v-model="orderMode"
          :disabled="disabled"
        >
          <template #prefix
            ><span class="sort-prefix" aria-hidden="true"
              ><ArrowUpDown />{{ $t("排序") }} ·</span
            ></template
          >
        </SelectField>
        <Button
          class="upload"
          :disabled="disabled"
          :aria-label="$t('上传作品')"
          :title="$t('上传作品')"
          @click="emit('upload')"
          ><Upload /><span>{{ $t("上传作品") }}</span></Button
        >
      </div>
    </template>
  </div>
</template>

<style scoped>
.workbar,
.regular,
.batch,
.selected,
.help,
.sort-prefix,
.works-title {
  display: flex;
  align-items: center;
  gap: 8px;
  white-space: nowrap;
}
.workbar {
  min-height: 68px;
  font-size: 14px;
}
.works-title {
  font-size: 18px;
  font-weight: 600;
  align-items: baseline;
  gap: 10px;
}
.works-title small {
  font-size: 14px;
  font-weight: 450;
}
.divider,
.works-title:not(:last-child)::after {
  content: "";
  flex: none;
  align-self: center;
  width: 1px;
  height: 18px;
  background: #ffffff24;
  margin-inline: 8px;
}
.all,
.selected,
.help {
  min-height: 44px;
  gap: 8px;
  border-radius: var(--radius-control);
}
.all :deep(.yo-checkbox-box) {
  width: 18px;
  height: 18px;
  border-radius: 5px;
}
.all:not(.checked, .partial) :deep(.yo-checkbox-box) {
  border-color: #636670;
}
.selected,
.help {
  font-size: 13px;
  padding: 0 8px;
}
.help,
.sort-prefix {
  color: var(--muted);
}
.selected,
.hint {
  color: var(--accent);
}
.selected {
  min-width: 0;
}
.selected span {
  overflow: hidden;
  text-overflow: ellipsis;
}
.selected svg {
  width: 15px;
}
.regular,
.batch,
.hint {
  margin-left: auto;
}
.regular {
  min-width: 0;
  gap: 6px;
}
.regular :deep(.yo-select-trigger) {
  background: none;
  border: none;
  min-width: 0;
  padding-inline: 10px;
  gap: 6px;
  min-height: 38px;
}
.sort-prefix {
  align-items: center;
  gap: 6px;
  flex: none;
}
.help:hover,
.help[aria-expanded="true"],
.selected:hover,
.regular :deep(.yo-select-trigger:is(:hover, [data-state="open"])) {
  background: var(--surface-hover);
  color: var(--fg);
}
.upload {
  font-size: 14px;
  min-height: 38px;
}
.batch {
  gap: 4px;
  flex: none;
}
.batch :deep(.btn) {
  font-size: 14px;
  font-weight: 450;
  padding-inline: 8px;
  gap: 7px;
  color: var(--fg);
}
.batch :deep(.icon),
.batch :deep(.btn) {
  min-height: 44px;
  min-width: 40px;
}
.batch .remove {
  color: #ffada9;
}
.batch .remove:enabled:hover {
  background: #ff908e16;
  color: #ffc3c1;
}
.more,
.touch {
  display: none;
}
.tips {
  padding: 14px 17px;
  width: min(300px, calc(100vw - 24px));
  font-size: 13px;
  line-height: 1.7;
  color: var(--muted);
  overflow-wrap: anywhere;
}
.title {
  font-weight: 550;
  font-size: 14px;
  color: var(--fg);
  margin-bottom: 6px;
}
.mouse {
  display: block;
}
.touch + .mouse {
  margin-top: 6px;
}
@media (pointer: coarse) {
  .mouse {
    display: none;
  }
  .touch {
    display: block;
  }
}
@container (max-width: 920px) {
  .batch .wide.btn span,
  .help span {
    display: none;
  }
  .batch {
    gap: 1px;
  }
  .batch :deep(.btn) {
    font-size: 13px;
  }
  .divider {
    margin-inline: 4px;
  }
}
@container (max-width: 800px) {
  .workbar {
    min-height: 60px;
    gap: 5px;
  }
  .works-title {
    font-size: 16px;
    gap: 6px;
  }
  .works-title small {
    font-size: 13px;
  }
  .regular :deep(.yo-select-trigger),
  .upload,
  .help {
    min-height: 44px;
  }
  .regular {
    gap: 3px;
  }
  .sort-prefix,
  .selecting .works-title,
  .picking .works-title {
    display: none;
  }
  .hint {
    margin-left: 0;
    margin-right: auto;
    white-space: normal;
    font-size: 13px;
  }
}
@container (max-width: 680px) {
  .batch .wide {
    display: none;
  }
  .more {
    display: flex;
  }
  .batch :deep(.icon),
  .batch :deep(.btn),
  .help,
  .all {
    min-width: 44px;
    justify-content: center;
  }
  .batch :deep(.btn) {
    padding-inline: 6px;
    gap: 5px;
  }
  .upload span,
  .selecting .all :deep(.yo-checkbox-label) {
    display: none;
  }
  .upload {
    min-width: 44px;
    padding: 0;
  }
  .selected {
    padding: 0 4px;
    gap: 4px;
  }
  .regular :deep(.yo-select-trigger) {
    padding-inline: 6px;
    gap: 4px;
  }
}
@container (max-width: 480px) {
  .workbar,
  .regular {
    gap: 0;
  }
  .divider,
  .works-title:not(:last-child)::after {
    margin-inline: 7px;
  }
  .selected {
    padding: 0;
  }
  .batch :deep(.btn) {
    padding-inline: 4px;
  }
  .help {
    padding: 0;
  }
  .all {
    font-size: 13px;
    gap: 5px;
  }
  .batch :deep(.btn span) {
    display: none;
  }
}
@container (max-width: 480px) and (min-width: 350px) {
  .workbar:lang(zh) .batch :deep(.btn span) {
    display: inline;
  }
}
@container (max-width: 350px) {
  .all :deep(.yo-checkbox-label),
  .regular .divider {
    display: none;
  }
  .regular :deep(.yo-select-trigger) {
    font-size: 12px;
    padding-inline: 3px;
  }
  .works-title:not(:last-child)::after {
    margin-inline: 2px;
  }
  .selected {
    font-size: 12px;
    gap: 2px;
  }
  .batch {
    gap: 0;
  }
}
</style>
