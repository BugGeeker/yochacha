<script setup lang="ts">
import { locale, translate as t } from "../../locale";
import { Download } from "@yochacha/ui";
import {
  exportBackup,
  startRestore,
  previewRestore,
  clearBackup,
  stopBackup,
  removeLibrary,
  type Preview,
} from "@yochacha/api-client";
import ResetLibrary from "./ResetLibrary.vue";
import TaskList from "./TaskList.vue";
import ExportOptions from "./ExportOptions.vue";
import RestorePreview from "./RestorePreview.vue";
import { computed, ref, watch } from "vue";
import {
  Button,
  CheckBoxField,
  SelectField,
  TextField,
  Meter,
  RefreshCw,
  Upload,
  Trash2,
} from "@yochacha/ui";
import { useAction } from "../../shared/useAction";
import { bytes } from "../../shared/format";
import { useBackupTasks, download } from "./useBackupTasks";
import { useBackupUpload } from "./useBackupUpload";
const props = defineProps<{ setup?: boolean; days?: number }>();
function restoreSession() {
  const key = "yochacha.restoreSession";
  const previous = sessionStorage.getItem(key);
  if (previous) return previous;
  const value = Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  sessionStorage.setItem(key, value);
  return value;
}
const token = ref(props.setup ? restoreSession() : ""),
  password = ref(""),
  archiveKey = ref(""),
  protect = ref(true),
  admin = ref(""),
  adminPassword = ref(""),
  confirm = ref(false);
const mode = ref<"browser" | "stream" | "server">("browser");
const restore = ref(!!props.setup),
  server = ref(false),
  source = ref(""),
  picker = ref<HTMLInputElement>(),
  file = ref<File>(),
  plan = ref<Preview>();
const removeId = ref(""),
  resume = ref("");
const { busy, error, run } = useAction();
const setupToken = () => (props.setup ? token.value : undefined);
const { listing, refresh, warning, signal, rates } = useBackupTasks(setupToken);
const { upload, percent, hint } = useBackupUpload(setupToken, signal);
const available = computed(() =>
  server.value
    ? listing.value.archives
    : listing.value.items
        .filter((t) => t.kind === "upload" && t.phase === "ready")
        .map((t) => ({ id: t.id, size: t.total })),
);
const proof = () => ({
  password: password.value,
  backupPassword: protect.value ? archiveKey.value : undefined,
});
const date = (time: number) =>
  new Date(time * 1000).toLocaleString(locale.value);
const emptyValue = "\u0000";
const serverOptions = computed(() => [
  { value: "false", label: t("浏览器上传") },
  { value: "true", label: t("服务器备份目录") },
]);
const resumeOptions = computed(() => [
  { value: emptyValue, label: t("自动识别或新建") },
  ...listing.value.items
    .filter((item) => item.phase === "upload")
    .map((item) => ({
      value: item.id,
      label:
        date(item.updated) +
        " · " +
        bytes(item.done) +
        " / " +
        bytes(item.total),
    })),
]);
const sourceOptions = computed(() => [
  {
    value: emptyValue,
    label: server.value ? t("请选择归档") : t("使用所选文件"),
  },
  ...available.value.map((archive) => ({
    value: archive.id,
    label: archive.id + " · " + bytes(archive.size),
  })),
]);
function setServer(value: string) {
  server.value = value === "true";
}
function setResume(value: string) {
  resume.value = value === emptyValue ? "" : value;
}
function setSource(value: string) {
  source.value = value === emptyValue ? "" : value;
  resetFile();
}
watch([restore, server, protect, source, file, token, archiveKey], () => {
  plan.value = undefined;
  confirm.value = false;
  adminPassword.value = "";
});
function resetFile() {
  file.value = undefined;
  resume.value = "";
  if (picker.value) picker.value.value = "";
}
watch([server, restore], () => {
  resetFile();
  source.value = "";
});
function choose(e: Event) {
  file.value = (e.target as HTMLInputElement).files?.[0];
  source.value = "";
}
function submit() {
  void run(async () => {
    if (!restore.value) {
      const result = await exportBackup(
        {
          body: {
            ...proof(),
            mode: mode.value,
            plain: !protect.value,
          },
        },
        signal,
      );
      password.value = "";
      archiveKey.value = "";
      if (mode.value === "stream") download(result.taskId);
    } else if (plan.value) {
      if (!confirm.value) return;
      const id = plan.value.id;
      await startRestore(
        {
          id,
          setupToken: setupToken(),
          body: {
            ...proof(),
            admin: admin.value,
            adminPassword: adminPassword.value,
            confirm: confirm.value,
          },
        },
        signal,
      );
      window.dispatchEvent(
        new CustomEvent("restore-start", {
          detail: { id, token: token.value },
        }),
      );
      return;
    } else {
      let id = source.value;
      if (file.value && !server.value) {
        id = await upload(
          file.value,
          password.value,
          resume.value || undefined,
        );
        // 上传已通过分块校验。重输备份密码时直接复用服务器上的归档。
        resetFile();
        source.value = id;
        await refresh();
      }
      if (!id) throw Error("请选择备份包");
      plan.value = await previewRestore(
        {
          setupToken: setupToken(),
          body: {
            ...proof(),
            server: server.value,
            source: id,
          },
        },
        signal,
      );
    }
    await refresh();
  });
}
function stop(id: string) {
  void run(async () => {
    await stopBackup({ id, setupToken: setupToken() }, signal);
    await refresh();
  });
}
function clear(id: string) {
  void run(async () => {
    await clearBackup({ id, setupToken: setupToken() }, signal);
    if (source.value === id) source.value = "";
    if (resume.value === id) resume.value = "";
    if (plan.value?.id === id) {
      plan.value = undefined;
      confirm.value = false;
      adminPassword.value = "";
    }
    await refresh();
  });
}
function remove(id: string) {
  void run(async () => {
    await removeLibrary(
      {
        id,
        body: {
          password: password.value,
          confirm: id,
        },
      },
      signal,
    );
    removeId.value = "";
    password.value = "";
    await refresh();
  });
}
</script>
<template>
  <div class="stack backup">
    <div class="row">
      <h3>{{ $t("完整备份与恢复") }}</h3>
      <Button variant="ghost" :aria-label="$t('刷新备份任务')" @click="refresh"
        ><RefreshCw
      /></Button>
    </div>
    <div v-if="!setup" class="switch inline">
      <button
        :aria-pressed="!restore"
        :disabled="busy"
        @click="restore = false"
      >
        {{ $t("导出") }}
      </button>
      <button :aria-pressed="restore" :disabled="busy" @click="restore = true">
        {{ $t("恢复") }}
      </button>
    </div>
    <form @submit.prevent="submit">
      <fieldset class="stack" :disabled="busy">
        <TextField
          v-if="!setup"
          v-model="password"
          :label="$t('当前管理员密码')"
          type="password"
          autocomplete="current-password"
          required
        />
        <ExportOptions v-if="!restore" v-model="mode" />
        <template v-else>
          <div class="field">
            <span>{{ $t("备份来源") }}</span>
            <SelectField
              :label="$t('备份来源')"
              :options="serverOptions"
              :model-value="String(server)"
              @update:model-value="setServer"
            />
          </div>
          <div
            v-if="!server && listing.items.some((t) => t.phase === 'upload')"
            class="field"
          >
            <span>{{ $t("续传任务") }}</span>
            <SelectField
              :label="$t('续传任务')"
              :options="resumeOptions"
              :model-value="resume || emptyValue"
              @update:model-value="setResume"
            />
          </div>
          <label v-if="!server" class="field"
            >{{ $t("选择或重新选择同一文件续传")
            }}<input
              ref="picker"
              type="file"
              :disabled="busy"
              accept=".ycb"
              @change="choose"
          /></label>
          <div v-if="available.length || server" class="field">
            <span>{{ server ? $t("服务器归档") : $t("已上传的备份") }}</span>
            <SelectField
              :label="server ? $t('服务器归档') : $t('已上传的备份')"
              :options="sourceOptions"
              :model-value="source || emptyValue"
              @update:model-value="setSource"
            />
          </div>
        </template>
        <CheckBoxField
          v-model="protect"
          class="choice"
          :label="restore ? $t('备份包已加密') : $t('使用独立密码加密完整备份')"
        />
        <TextField
          v-if="protect"
          v-model="archiveKey"
          :label="$t('备份密码')"
          type="password"
          autocomplete="off"
          required
        />
        <small v-else class="error">{{
          $t(
            "未加密的归档会暴露账号记录、标题与标签。媒体保持原存储状态。请只使用可信来源。",
          )
        }}</small>
        <Meter v-if="hint" :value="percent" :label="hint" />
        <RestorePreview
          v-if="restore && plan"
          :plan="plan"
          :setup="setup"
          v-model:admin="admin"
          v-model:admin-password="adminPassword"
          v-model:confirm="confirm"
        />
        <Button
          variant="primary"
          type="submit"
          :loading="busy"
          :disabled="!!plan?.shortfall || (restore && !!plan && !confirm)"
          ><component :is="restore ? Upload : Download" />{{
            restore
              ? plan
                ? $t("开始整库恢复")
                : $t("检查备份")
              : $t("导出完整备份")
          }}</Button
        >
      </fieldset>
    </form>
    <p v-if="error || warning" role="alert" class="error">
      {{ $t(error || warning) }}
    </p>
    <TaskList
      :items="listing.items"
      :days="days"
      :busy="busy"
      :rates="rates"
      @stop="stop"
      @clear="clear"
    />
    <template v-if="listing.libraries.length">
      <h3>{{ $t("保留的旧库") }}</h3>
      <small>{{
        $t("旧库没有保留期限。删除前请独立验证备份，删除无法撤销。")
      }}</small>
      <div v-for="g in listing.libraries" :key="g.id" class="stack task-row">
        <strong>{{ date(g.created) }} · {{ g.id.slice(0, 8) }}</strong>
        <Button
          v-if="removeId !== g.id"
          variant="ghost"
          @click="removeId = g.id"
          ><Trash2 />{{ $t("删除旧库") }}</Button
        >
        <div class="inline" v-else>
          <Button @click="removeId = ''">{{ $t("取消") }}</Button><Button
            variant="danger"
            :disabled="!password || busy"
            @click="remove(g.id)"
            >{{ $t("确认永久删除此旧库") }}</Button
          >
        </div>
      </div>
    </template>
    <ResetLibrary v-if="!setup" :disabled="busy" />
  </div>
</template>
<style scoped>
.backup fieldset {
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}
.backup > * {
  min-width: 0;
}
.task-row,
.restore-check {
  background: var(--bg);
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 14px;
  gap: 10px;
  overflow-wrap: anywhere;
}
.task-row :deep(.inline) {
  flex-wrap: wrap;
}
.backup .switch {
  justify-self: start;
}
</style>
