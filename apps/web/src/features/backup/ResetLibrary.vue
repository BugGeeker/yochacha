<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from "vue";
import { confirmReset, prepareReset } from "@yochacha/api-client";
import { Button, Modal, TextField, Trash2 } from "@yochacha/ui";
import { locale, translate } from "../../locale";
import { useAction } from "../../shared/useAction";

defineProps<{ disabled: boolean }>();
const open = ref(false);
const password = ref("");
const phrase = ref("");
const ticket = ref("");
const armed = ref(false);
let delay = 0;
onUnmounted(() => window.clearTimeout(delay));
const warning = ref<HTMLElement>();
const expected = computed(() => translate("永久清空全部数据"));
const { run, busy, error } = useAction();
function close() {
  if (busy.value) return;
  window.clearTimeout(delay);
  armed.value = false;
  open.value = false;
  password.value = phrase.value = ticket.value = error.value = "";
}
watch(locale, close);
function prepare() {
  if (ticket.value || !password.value || phrase.value !== expected.value)
    return;
  void run(async () => {
    const result = await prepareReset({
      body: { password: password.value, phrase: phrase.value },
    });
    password.value = phrase.value = "";
    ticket.value = result.id;
    // An accidental double click on Continue must not trigger deletion.
    delay = window.setTimeout(() => (armed.value = true), 1000);
    await nextTick();
    warning.value?.focus();
  });
}
function clear() {
  if (!ticket.value || !armed.value) return;
  armed.value = false;
  void run(async () => {
    const id = ticket.value;
    try {
      await confirmReset({ body: { id, confirm: true } });
      window.location.replace("/");
    } catch (e) {
      ticket.value = "";
      throw e;
    }
  });
}
</script>
<template>
  <section class="reset-area stack">
    <h3 class="inline">
      <Trash2 aria-hidden="true" />{{ $t("清空全盘数据") }}
    </h3>
    <p>
      {{
        $t(
          "删除所有成员的账号、媒体、作品集、设置、应用内备份和留存旧库。请先将需要的备份下载到其他位置。",
        )
      }}
    </p>
    <Button variant="danger" :disabled="disabled" @click="open = true">{{
      $t("清空全盘数据")
    }}</Button>
  </section>
  <Modal
    v-if="open"
    :open="true"
    :title="$t(ticket ? '最后确认' : '清空全盘数据')"
    @update:open="close"
  >
    <form v-if="!ticket" class="stack reset-content" @submit.prevent="prepare">
      <p>
        {{
          $t(
            "删除所有成员的账号、媒体、作品集、设置、应用内备份和留存旧库。请先将需要的备份下载到其他位置。",
          )
        }}
      </p>
      <p>{{ $t("服务器备份目录中手动放入的画廊备份也会被删除。") }}</p>
      <TextField
        :label="$t('当前管理员密码')"
        v-model="password"
        type="password"
        autocomplete="current-password"
        required
        :disabled="busy"
      />
      <div class="stack phrase">
        <span>{{ $t("请准确输入以下文字") }}</span>
        <code>{{ expected }}</code>
        <TextField
          :label="$t('确认文字')"
          v-model="phrase"
          autocomplete="off"
          autocapitalize="off"
          :spellcheck="false"
          required
          :disabled="busy"
        />
      </div>
      <p v-if="error" role="alert" class="error">{{ $t(error) }}</p>
      <div class="reset-actions">
        <Button :disabled="busy" @click="close">{{ $t("取消") }}</Button>
        <Button
          variant="danger"
          type="submit"
          :disabled="!password || phrase !== expected"
          :loading="busy"
          >{{ $t("继续确认") }}</Button
        >
      </div>
    </form>
    <div v-else class="stack reset-content">
      <strong ref="warning" tabindex="-1" role="alert" class="danger">{{
        $t("所有数据将永久删除，应用内备份和旧库也无法恢复。")
      }}</strong>
      <p>
        {{
          $t("所有设备将退出登录。清空后将重新开放安装向导，请立即创建管理员。")
        }}
      </p>
      <div class="reset-actions">
        <Button :disabled="busy" @click="close">{{ $t("取消") }}</Button>
        <Button
          variant="danger"
          :loading="busy"
          :disabled="!armed"
          @click="clear"
          >{{ $t(busy ? "正在清空" : "确认永久清空") }}</Button
        >
      </div>
    </div>
  </Modal>
</template>
<style scoped>
.reset-area {
  margin-top: 14px;
  padding: 18px;
  border: 1px solid color-mix(in srgb, #ed7378 38%, var(--line));
  background: color-mix(in srgb, #ed7378 5%, var(--bg));
  border-radius: 12px;
  gap: 12px;
  justify-items: start;
}
.reset-area h3 {
  color: #ffaca9;
}
.reset-area p,
.reset-content p {
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.reset-area p {
  color: var(--muted);
}
.phrase {
  gap: 8px;
}
.phrase code {
  padding: 12px;
  background: var(--bg);
  border-radius: 8px;
  user-select: all;
  overflow-wrap: anywhere;
  white-space: normal;
}
.reset-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  flex-wrap: wrap;
}
.reset-content strong {
  line-height: 1.6;
  outline: none;
}
@media (max-width: 520px) {
  .reset-actions {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
  }
  .reset-area :deep(.btn),
  .reset-actions :deep(.btn) {
    width: 100%;
    height: auto;
    min-height: 44px;
    white-space: normal;
  }
}
</style>
