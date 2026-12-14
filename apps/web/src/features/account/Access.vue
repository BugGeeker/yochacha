<script setup lang="ts">
import CompactSelect from "../../shared/CompactSelect.vue";
import {
  setup,
  login,
  changePassword,
  initializeKey,
  verifyRecovery,
  recover as recoverAccount,
} from "@yochacha/api-client";

import { languages, locale } from "../../locale";
import { ref, computed, defineAsyncComponent } from "vue";
import PasswordHint from "./PasswordHint.vue";
import {
  Mark,
  Button,
  TextField,
  ArrowRight,
  ShieldCheck,
  LockKeyhole,
  KeyRound,
} from "@yochacha/ui";
import { useAction } from "../../shared/useAction";
import { type Status } from "@yochacha/api-client";
const SetupRestoreDialog = defineAsyncComponent(
  () => import("./SetupRestoreDialog.vue"),
);
const props = defineProps<{ status: Status; renamed: boolean }>();
const emit = defineEmits<{ refresh: []; logout: [] }>();
const restoring = ref(false);
const notice = ref("");
const username = ref(""),
  password = ref(""),
  token = ref(""),
  encrypted = ref(true),
  recovery = ref(""),
  key = ref(""),
  recover = ref(false),
  regenerate = ref(false);
const { busy, error, run } = useAction();
const mode = computed(() =>
  key.value
    ? "backup"
    : regenerate.value
      ? "setup_key"
      : props.status.setup
        ? "setup"
        : props.status.user?.step === "ready"
          ? "login"
          : (props.status.user?.step ?? (recover.value ? "recover" : "login")),
);
const headings = {
  setup: ["创建私人画廊", "设置首位管理员与全局存储方式。", "创建画廊"],
  login: ["欢迎回来", "登录以浏览你的私人收藏。", "登录"],
  change_password: [
    "设置个人密码",
    "首次登录后，请更换管理员提供的初始密码。",
    "更新并重新登录",
  ],
  setup_key: [
    "创建恢复密钥",
    "请再次输入密码，以保护你的独立媒体密钥。",
    "生成恢复密钥",
  ],
  backup: [
    "备份恢复密钥",
    "请将密钥完整保存至离线安全位置。关闭后将不再显示。",
    "我已安全备份",
  ],
  verify_recovery: [
    "验证备份",
    "请从已保存的备份中回填密钥。验证通过后才可以开始导入。",
    "验证并进入画廊",
  ],
  recover: [
    "恢复访问",
    "请填写当前用户名、已验证的恢复密钥和新密码。重设后所有设备需要重新登录。",
    "重设密码",
  ],
};
function submit() {
  void run(async () => {
    notice.value = "";
    const m = mode.value;
    const creds = { username: username.value.trim(), password: password.value };
    if (m === "setup" || m === "login") {
      if (m === "setup")
        await setup({
          body: {
            ...creds,
            locale: locale.value,
            encrypted: encrypted.value,
            token: token.value.trim(),
          },
        });
      await login({ body: creds });
    } else if (m === "change_password")
      await changePassword({ body: { password: password.value } });
    else if (m === "setup_key") {
      key.value = (
        await initializeKey({
          body: {
            password: password.value,
          },
        })
      ).recovery;
      regenerate.value = false;
    } else if (m === "backup") {
      key.value = "";
      recovery.value = "";
      return;
    } else if (m === "verify_recovery")
      await verifyRecovery({ body: { recovery: recovery.value.trim() } });
    else if (m === "recover") {
      await recoverAccount({
        body: { ...creds, recovery: recovery.value.trim() },
      });
      recover.value = false;
      notice.value = "密码已重设，请使用新密码登录。";
    }
    password.value = "";
    token.value = "";
    recovery.value = "";
    emit("refresh");
  });
}
</script>
<template>
  <main class="access">
    <section class="front">
      <header class="row">
        <Mark /><CompactSelect :text="languages[locale]"
          ><select :aria-label="$t('语言')" v-model="locale">
            <option v-for="(name, key) in languages" :key="key" :value="key">
              {{ name }}
            </option>
          </select></CompactSelect
        >
      </header>
      <div
        class="stack"
        role="alert"
        v-if="status.setup && status.missingTools?.length"
      >
        <h1>{{ $t("缺少媒体工具") }}</h1>
        <p>{{ status.missingTools.join(", ") }}</p>
        <p>
          {{
            $t(
              "请安装包含所列编码器的 FFmpeg 和 FFprobe，并添加到服务的 PATH。",
            )
          }}
        </p>
        <Button @click="emit('refresh')">{{ $t("重新检测") }}</Button>
      </div>
      <form v-else class="stack credentials" @submit.prevent="submit">
        <div>
          <h1>{{ $t(headings[mode][0]) }}</h1>
          <p>{{ $t(headings[mode][1]) }}</p>
        </div>
        <template v-if="mode === 'setup'">
          <TextField
            :label="$t('初始化凭据')"
            type="password"
            v-model="token"
            required
            autocomplete="off"
            :placeholder="$t('部署时生成的凭据')"
          />
          <small>{{
            $t("本地开发时可在 apps/api/data/setup-token 查看。")
          }}</small>
        </template>
        <TextField
          v-if="!status.user"
          :label="$t('用户名')"
          autocomplete="username"
          v-model="username"
          required
          :placeholder="$t('输入用户名')"
        />
        <TextField
          v-if="['verify_recovery', 'recover'].includes(mode)"
          :label="$t('恢复密钥')"
          autocomplete="off"
          type="password"
          v-model="recovery"
          required
        />
        <TextField
          v-if="!['verify_recovery', 'backup'].includes(mode)"
          :label="
            ['change_password', 'recover'].includes(mode)
              ? $t('新密码')
              : $t('密码')
          "
          type="password"
          :autocomplete="
            ['setup', 'change_password', 'recover'].includes(mode)
              ? 'new-password'
              : 'current-password'
          "
          required
          v-model="password"
          :placeholder="
            ['setup', 'change_password', 'recover'].includes(mode)
              ? $t('1 到 256 个字符')
              : $t('输入密码')
          "
        />
        <PasswordHint
          v-if="['setup', 'change_password', 'recover'].includes(mode)"
          :password="password"
        />
        <label v-if="mode === 'setup'" class="choice"
          ><LockKeyhole /><span
            >{{ $t("加密媒体文件")
            }}<small
              >{{
                encrypted
                  ? $t("仅保护媒体，标题与标签保持明文。")
                  : $t("所有用户的媒体将以明文存放。")
              }}{{ $t("首次入库后固定。") }}</small
            ></span
          ><input type="checkbox" v-model="encrypted"
        /></label>
        <template v-if="mode === 'backup'"
          ><code class="secret">{{ key }}</code
          ><small>{{
            $t("若同时遗失密码与恢复密钥，管理员也无法找回加密内容。")
          }}</small></template
        >
        <p v-if="notice" role="status">{{ $t(notice) }}</p>
        <p v-else-if="renamed && mode === 'login' && !error" role="status">
          {{ $t("用户名已更新，请用新用户名和原密码登录。") }}
        </p>
        <p v-if="error" class="error" role="alert">{{ $t(error) }}</p>
        <Button type="submit" variant="primary" :loading="busy"
          >{{ busy ? $t("正在处理…") : $t(headings[mode][2]) }}<ArrowRight
        /></Button>
        <Button
          variant="ghost"
          v-if="mode === 'verify_recovery'"
          @click="
            regenerate = true;
            error = '';
          "
          ><KeyRound />{{ $t("重新生成并作废旧备份") }}</Button
        >
        <Button
          variant="ghost"
          v-if="mode === 'recover' || (mode === 'login' && status.encrypted)"
          @click="
            recover = !recover;
            notice = '';
            error = '';
            password = '';
            recovery = '';
          "
          >{{ recover ? $t("返回登录") : $t("使用恢复密钥") }}</Button
        >
        <Button v-if="status.user" variant="ghost" @click="emit('logout')">{{
          $t("退出登录")
        }}</Button>
      </form>
      <Button
        variant="ghost"
        v-if="status.setup && !status.missingTools?.length"
        @click="restoring = true"
        >{{ $t("从完整备份恢复") }}</Button
      >
      <SetupRestoreDialog v-if="restoring" v-model:open="restoring" />
      <span class="online"><i />{{ $t("服务在线") }}</span>
    </section>
    <aside class="art" aria-hidden="true">
      <svg viewBox="-430 -430 860 860">
        <defs>
          <linearGradient id="iris" x2="0.72" y2="1">
            <stop stop-color="#f1efff" />
            <stop offset=".4" stop-color="#999bfd" />
            <stop offset="1" stop-color="#4b478d" stop-opacity=".12" />
          </linearGradient>
        </defs>
        <g fill="none" stroke="url(#iris)" stroke-width="1.15">
          <ellipse
            v-for="i in 132"
            :key="i"
            :rx="145 + i * 1.91"
            :ry="102 + i * 0.7"
            :transform="
              'rotate(' + i * 1.84 + ') translate(0 ' + (i * 0.55 - 38) + ')'
            "
          />
        </g>
      </svg>
      <footer class="row"><span>Yochacha 私匣</span><ShieldCheck /></footer>
    </aside>
  </main>
</template>
