<script setup lang="ts">
import {
  renameUser,
  updateSecurity,
  confirmSecurity,
} from "@yochacha/api-client";

import { ref } from "vue";
import { Notice, Button, CheckBoxField, TextField, Modal } from "@yochacha/ui";
import { useAction } from "../../shared/useAction";
import PasswordHint from "./PasswordHint.vue";

const props = defineProps<{ encrypted: boolean; username: string }>();
const emit = defineEmits<{ close: []; changed: [] }>();
const { run, busy, error } = useAction();
const renaming = ref(false),
  newName = ref(props.username);
const currentPassword = ref(""),
  password = ref(""),
  repeat = ref(""),
  rotate = ref(false);
const key = ref(""),
  checking = ref(false),
  recovery = ref("");
function switchMode(rename: boolean) {
  if (busy.value || renaming.value === rename) return;
  renaming.value = rename;
  newName.value = props.username;
  currentPassword.value = password.value = repeat.value = error.value = "";
  rotate.value = false;
}
function save() {
  void run(async () => {
    if (renaming.value) {
      const username = newName.value;
      if (username.trim() !== username) throw Error("用户名首尾不能有空格");
      if (new TextEncoder().encode(username).length > 80)
        throw Error("用户名太长，请控制在 80 个 UTF-8 字节以内");
      await renameUser({
        body: { username, currentPassword: currentPassword.value },
      });
      currentPassword.value = "";
      // 锁定通知可能先于请求响应到达，此时弹窗已卸载。
      window.dispatchEvent(new Event("username-changed"));
      return;
    }
    if (checking.value) {
      await confirmSecurity({ body: { recovery: recovery.value.trim() } });
    } else if (key.value) {
      key.value = "";
      checking.value = true;
      return;
    } else {
      if (password.value !== repeat.value)
        throw Error("两次输入的新密码不一致");
      const result = await updateSecurity({
        body: {
          currentPassword: currentPassword.value,
          password: password.value,
          rotateRecovery: rotate.value,
        },
      });
      currentPassword.value = password.value = repeat.value = "";
      if ("recovery" in result) {
        key.value = result.recovery;
        return;
      }
    }
    recovery.value = "";
    emit("changed");
  });
}
</script>
<template>
  <Modal
    :open="true"
    :title="$t('账号安全')"
    :busy="busy"
    @update:open="!busy && emit('close')"
  >
    <form class="stack security-form" @submit.prevent="save">
      <template v-if="checking">
        <p>
          {{
            $t(
              "请在生成后的 10 分钟内从新备份回填。验证成功后，新密码与新恢复密钥会一起生效。",
            )
          }}
        </p>
        <TextField
          :label="$t('新恢复密钥')"
          type="password"
          :disabled="busy"
          autocomplete="off"
          v-model="recovery"
          required
        />
      </template>
      <template v-else-if="key">
        <p>
          {{ $t("请离线保存新恢复密钥。下一步会隐藏它，验证前请保留旧备份。") }}
        </p>
        <code class="secret">{{ key }}</code>
      </template>
      <template v-else>
        <div class="underline-tabs" role="group" :aria-label="$t('修改项目')">
          <button
            type="button"
            :disabled="busy"
            :aria-pressed="!renaming"
            @click="switchMode(false)"
          >
            {{ $t("登录密码") }}
          </button>
          <button
            type="button"
            :disabled="busy"
            :aria-pressed="renaming"
            @click="switchMode(true)"
          >
            {{ $t("用户名") }}
          </button>
        </div>
        <small class="account-name"
          >{{ $t("当前用户名") }}　<bdi>{{ username }}</bdi></small
        >
        <template v-if="renaming">
          <TextField
            :label="$t('新用户名')"
            autocomplete="off"
            autocapitalize="none"
            spellcheck="false"
            :disabled="busy"
            required
            v-model="newName"
          />
          <small>{{
            encrypted
              ? $t(
                  "改名后，请用新用户名登录或恢复访问。密码、恢复密钥和已有共享保持不变。",
                )
              : $t("改名后，请用新用户名登录。密码和已有共享保持不变。")
          }}</small>
        </template>
        <TextField
          :label="$t('当前密码')"
          type="password"
          :disabled="busy"
          autocomplete="current-password"
          required
          v-model="currentPassword"
        />
        <template v-if="!renaming">
          <TextField
            :label="$t('新密码')"
            type="password"
            :disabled="busy"
            autocomplete="new-password"
            required
            v-model="password"
            :placeholder="$t('1 到 256 个字符')"
          />
          <PasswordHint :password="password" />
          <TextField
            :label="$t('确认新密码')"
            type="password"
            :disabled="busy"
            autocomplete="new-password"
            required
            v-model="repeat"
          />
          <CheckBoxField
            :disabled="busy"
            v-if="encrypted"
            v-model="rotate"
            class="choice"
          >
            <span
              >{{ $t("同时更换恢复密钥")
              }}<small>{{
                $t("需先备份并回填新密钥。验证成功后，旧密钥失效。")
              }}</small></span
            >
          </CheckBoxField>
        </template>
      </template>
      <Notice tone="warning">{{
        $t("更改生效后，所有设备需要重新登录，未完成的转码任务需要重新授权。")
      }}</Notice>
      <Notice v-if="error" tone="error">{{ $t(error) }}</Notice>
      <footer class="modal-actions">
        <Button :disabled="busy" @click="emit('close')">{{
          $t("取消")
        }}</Button>
        <Button
          v-if="renaming"
          type="submit"
          variant="primary"
          :loading="busy"
          :disabled="
            !newName.trim() || newName === username || !currentPassword
          "
          >{{ $t("修改用户名") }}</Button
        >
        <Button v-else type="submit" variant="primary" :loading="busy">{{
          checking
            ? $t("验证并保存")
            : key
              ? $t("已备份，继续验证")
              : rotate
                ? $t("生成新恢复密钥")
                : $t("修改密码")
        }}</Button>
      </footer>
    </form>
  </Modal>
</template>
<style scoped>
.underline-tabs {
  border-bottom: 1px solid var(--line);
}
.account-name {
  overflow-wrap: anywhere;
}
.account-name bdi {
  color: var(--fg);
}
</style>
