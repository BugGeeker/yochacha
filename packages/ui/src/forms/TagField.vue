<script setup lang="ts">
import { ref, useId, nextTick } from "vue";
import { X } from "@lucide/vue";
import Button from "../base/Button.vue";
import Modal from "../feedback/Modal.vue";
import { mergeTags } from "./tags";
const tags = defineModel<string[]>({ required: true });
const pending = defineModel<string>("pending", { required: true });
const input = ref<HTMLInputElement>();
const removing = ref<string>();
const id = useId();
function commit() {
  tags.value = mergeTags(tags.value, pending.value);
  pending.value = "";
}
function key(e: KeyboardEvent) {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === "Enter" || e.key === "," || e.key === "，") {
    e.preventDefault();
    commit();
  } else if (e.key === "Backspace" && !pending.value && tags.value.length) {
    e.preventDefault();
    removing.value = tags.value.at(-1);
  }
}
function paste(e: ClipboardEvent) {
  const text = e.clipboardData?.getData("text");
  if (!text || !/[,，\r\n]/.test(text)) return;
  e.preventDefault();
  const el = input.value!;
  pending.value =
    pending.value.slice(0, el.selectionStart ?? 0) +
    text +
    pending.value.slice(el.selectionEnd ?? pending.value.length);
  commit();
}
async function remove() {
  tags.value = tags.value.filter((tag) => tag !== removing.value);
  removing.value = undefined;
  await nextTick();
  input.value?.focus({ preventScroll: true });
}
</script>
<template>
  <div class="field tag-field">
    <label :for="id">{{ $t("标签") }}</label>
    <div class="tag-box" @click.self="input?.focus()">
      <TransitionGroup name="chip">
        <button
          class="tag-chip"
          type="button"
          v-for="tag in tags"
          :key="tag"
          :aria-label="$t('移除标签 ') + tag"
          @click="removing = tag"
        >
          <span>{{ tag }}</span><X aria-hidden="true" />
        </button>
      </TransitionGroup>
      <input
        ref="input"
        :id="id"
        v-model="pending"
        autocomplete="off"
        enterkeyhint="done"
        :placeholder="tags.length ? $t('添加标签') : $t('输入后按回车添加')"
        @keydown="key"
        @paste="paste"
      />
    </div>
    <Modal
      v-if="removing"
      :title="$t('移除标签？')"
      :open="true"
      @update:open="removing = undefined"
    >
      <div class="stack">
        <p>
          {{
            $t("移除「{tag}」后，其他作品或作品集的同名标签仍会保留。", {
              tag: removing ?? "",
            })
          }}
        </p>
        <footer class="row">
          <Button type="button" @click="removing = undefined">{{
            $t("取消")
          }}</Button>
          <Button type="button" variant="danger" @click="remove">{{
            $t("确认移除")
          }}</Button>
        </footer>
      </div>
    </Modal>
  </div>
</template>
<style scoped>
.tag-field {
  min-width: 0;
}
.tag-box {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  align-items: center;
  padding: 5px 7px;
  min-height: 38px;
  min-width: 0;
  border: 1px solid var(--glass-edge);
  border-radius: var(--radius-control);
  background: var(--surface-input);
  cursor: text;
  transition:
    border-color 0.16s,
    box-shadow 0.16s;
}
.tag-box:focus-within {
  border-color: #8d90ef;
  box-shadow: 0 0 0 2px #787cec26;
}
.tag-box input:not([type="checkbox"]) {
  flex: 1 1 86px;
  width: 0;
  min-width: min(80px, 100%);
  padding: 2px 4px;
  border: 0;
  background: none;
  outline: none;
  font-weight: 400;
}
.tag-chip {
  display: inline-flex;
  gap: 5px;
  align-items: center;
  max-width: 100%;
  padding: 3px 6px 3px 9px;
  min-height: 26px;
  font-size: 12px;
  color: #cdceff;
  background: #292a40;
  border: 1px solid #9096ff35;
  border-radius: 10px;
  transition:
    background 0.14s,
    color 0.14s;
}
.tag-chip span {
  overflow-wrap: anywhere;
  min-width: 0;
}
.tag-chip svg {
  width: 13px;
  height: 13px;
  opacity: 0.85;
}
.tag-chip:hover,
.tag-chip:focus-visible {
  color: white;
  background: #383957;
}
.chip-enter-active,
.chip-leave-active,
.chip-move {
  transition:
    opacity 0.14s,
    transform 0.18s var(--motion-out);
}
.chip-enter-from,
.chip-leave-to {
  opacity: 0;
  transform: scale(0.92) translateY(3px);
}
@media (pointer: coarse), (max-width: 850px) {
  .tag-chip {
    min-height: 34px;
    padding-inline: 10px;
    font-size: 14px;
  }
  .tag-box {
    min-height: 44px;
  }
}
</style>
