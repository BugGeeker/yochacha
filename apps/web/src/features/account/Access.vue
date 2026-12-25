<script setup lang="ts">
import {
  ApiError,
  setup,
  changePassword,
  initializeKey,
  verifyRecovery,
  recover as recoverAccount,
} from "@yochacha/api-client";

import { languages, locale, type Locale } from "../../locale";
import {
  ref,
  computed,
  defineAsyncComponent,
  watch,
  onScopeDispose,
} from "vue";
import { withSessionCookie } from "../../shared/sessionCookie";
import { lastChoice, saveChoice } from "./remember";
import { useLoginPow } from "./useLoginPow";
import LoginArt from "./LoginArt.vue";
import PasswordHint from "./PasswordHint.vue";
import {
  Notice,
  Mark,
  Button,
  CheckBoxField,
  TextField,
  SelectField,
  ArrowRight,
  LockKeyhole,
  KeyRound,
} from "@yochacha/ui";
import { message } from "../../shared/format";
import { useAction } from "../../shared/useAction";
import { type Status } from "@yochacha/api-client";
const SetupRestoreDialog = defineAsyncComponent(
  () => import("./SetupRestoreDialog.vue"),
);
const languageOptions = Object.entries(languages).map(([value, label]) => ({
  value: value as Locale,
  label,
}));
const props = defineProps<{
  status: Status;
  renamed: boolean;
  refresh: () => Promise<void>;
}>();
const emit = defineEmits<{ logout: [] }>();
const restoring = ref(false);
const notice = ref("");
const rememberMe = ref(lastChoice());
const username = ref(""),
  password = ref(""),
  encrypted = ref(false),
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
const pow = useLoginPow();
const created = ref(false);
const seconds = ref(0);
let timer: number | undefined;
let accountWait = false;
function clearWait() {
  window.clearInterval(timer);
  seconds.value = 0;
}
onScopeDispose(clearWait);
watch(username, () => {
  if (seconds.value && accountWait) {
    clearWait();
    error.value = "";
  }
});
function waitForRetry(delay: number, code?: string) {
  clearWait();
  accountWait = code === "login_wait";
  const until = performance.now() + Math.min(60, delay) * 1000;
  const update = () => {
    seconds.value = Math.ceil((until - performance.now()) / 1000);
    if (seconds.value <= 0) {
      clearWait();
      error.value = "";
    }
  };
  timer = window.setInterval(update, 250);
  update();
}
// A visibility refresh may observe completed setup before automatic login finishes.
watch(
  () => mode.value === "setup" || mode.value === "login",
  (active) => {
    if (!active) {
      pow.cancel();
      clearWait();
    }
  },
);
function warmLogin() {
  if (
    !busy.value &&
    (!seconds.value || accountWait) &&
    (mode.value === "login" || mode.value === "setup")
  )
    pow.warm();
}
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
function submit(event: SubmitEvent) {
  if (seconds.value || (created.value && props.status.setup)) return;
  void run(async () => {
    notice.value = "";
    const m = mode.value;
    if (m === "setup" || m === "login") {
      // Some password managers fill the DOM without dispatching input events.
      const form = new FormData(event.currentTarget as HTMLFormElement);
      username.value = String(form.get("username") ?? "").trim();
      password.value = String(form.get("password") ?? "");
    }
    const creds = { username: username.value.trim(), password: password.value };
    if (m === "setup" || m === "login") {
      if (m === "setup") {
        await setup({
          body: {
            ...creds,
            locale: locale.value,
            encrypted: encrypted.value,
          },
        });
        created.value = true;
      }
      try {
        const signedIn = await pow.signIn({
          ...creds,
          rememberMe: m === "login" && rememberMe.value,
        });
        if (m === "login" && signedIn.step === "ready")
          saveChoice(signedIn.rememberMe);
      } catch (e) {
        if (e instanceof ApiError && e.status === 429 && e.retryAfter)
          waitForRetry(e.retryAfter, e.code);
        if (m !== "setup") throw e;
        // Setup committed. Refresh even if the subsequent login response was lost.
        notice.value = "画廊已创建，请输入密码登录。";
        error.value = message(e);
      }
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
    } else if (m === "verify_recovery") {
      const choice = props.status.user?.rememberMe;
      await withSessionCookie(() =>
        verifyRecovery({ body: { recovery: recovery.value.trim() } }),
      );
      if (choice !== undefined) saveChoice(choice);
    } else if (m === "recover") {
      await recoverAccount({
        body: { ...creds, recovery: recovery.value.trim() },
      });
      recover.value = false;
      notice.value = "密码已重设，请使用新密码登录。";
    }
    password.value = "";
    recovery.value = "";
    await props.refresh();
    if (props.status.user) {
      notice.value = "";
      error.value = "";
    }
  });
}
</script>
<template>
  <main class="access">
    <section class="front">
      <header class="row">
        <Mark />
        <SelectField
          :label="$t('语言')"
          :options="languageOptions"
          v-model="locale"
        />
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
        <Button @click="refresh()">{{ $t("重新检测") }}</Button>
      </div>
      <form
        v-else
        method="post"
        class="stack credentials"
        @submit.prevent="submit"
      >
        <div>
          <h1>{{ $t(headings[mode][0]) }}</h1>
          <p>{{ $t(headings[mode][1]) }}</p>
        </div>
        <TextField
          v-if="!status.user"
          :label="$t('用户名')"
          name="username"
          autocomplete="username"
          v-model="username"
          @update:model-value="warmLogin"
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
          name="password"
          type="password"
          :autocomplete="
            ['setup', 'change_password', 'recover'].includes(mode)
              ? 'new-password'
              : 'current-password'
          "
          required
          v-model="password"
          @update:model-value="warmLogin"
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
        <CheckBoxField
          v-if="mode === 'setup'"
          v-model="encrypted"
          class="choice"
          ><LockKeyhole /><span
            >{{ $t("加密媒体文件")
            }}<small
              >{{
                encrypted
                  ? $t("仅保护媒体，标题与标签保持明文。")
                  : $t(
                      "默认明文存储。部署在云服务器等环境时，建议开启加密，降低磁盘被扫描时媒体内容泄露的风险。",
                    )
              }}
              {{ $t("首次入库后固定。") }}</small
            ></span
          ></CheckBoxField
        >
        <template v-if="mode === 'backup'"
          ><code class="secret">{{ key }}</code
          ><small>{{
            $t("若同时遗失密码与恢复密钥，管理员也无法找回加密内容。")
          }}</small></template
        >
        <CheckBoxField
          v-if="mode === 'login'"
          v-model="rememberMe"
          class="remember-choice"
          :disabled="busy"
          :label="$t('记住我')"
          aria-describedby="remember-hint"
        />
        <span v-if="mode === 'login'" id="remember-hint" hidden>{{
          $t("保持登录 7 天。勾选后，每次使用自动续期 1 年。")
        }}</span>
        <Notice v-if="notice && mode === 'login'" tone="success">{{
          $t(notice)
        }}</Notice>
        <Notice
          v-else-if="renamed && mode === 'login' && !error"
          tone="success"
        >
          {{ $t("用户名已更新，请用新用户名和原密码登录。") }}
        </Notice>
        <Notice v-if="error" tone="error">{{ $t(error) }}</Notice>
        <Button
          type="submit"
          variant="primary"
          :disabled="seconds > 0"
          :loading="busy || (created && status.setup)"
          >{{
            seconds
              ? $t("{seconds} 秒后重试", { seconds })
              : busy
                ? $t("正在处理…")
                : $t(headings[mode][2])
          }}<ArrowRight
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
          :disabled="busy"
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
        :disabled="busy || created"
        @click="restoring = true"
        >{{ $t("从完整备份恢复") }}</Button
      >
      <SetupRestoreDialog v-if="restoring" v-model:open="restoring" />
    </section>
    <aside class="art" aria-hidden="true">
      <LoginArt v-if="mode === 'login'" />
      <svg v-else viewBox="-430 -430 860 860">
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
      <footer><Mark /></footer>
    </aside>
  </main>
</template>
