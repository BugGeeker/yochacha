<script setup lang="ts">
import {
  listUsers,
  updateSettings,
  createUser,
  type Member,
} from "@yochacha/api-client";

import CdnPanel from "./CdnPanel.vue";
import BackupPanel from "../backup/BackupPanel.vue";
import PasswordHint from "./PasswordHint.vue";
import { onMounted, ref } from "vue";
import { Button, TextField, Plus } from "@yochacha/ui";
import { useAction } from "../../shared/useAction";
import { type Status } from "@yochacha/api-client";
import { languages } from "../../locale";
import { useRouter } from "vue-router";
const router = useRouter();
function back() {
  if (history.state?.fromGallery) router.back();
  else void router.replace("/");
}
const props = defineProps<{
  status: Status;
}>();
const emit = defineEmits<{ refresh: [] }>();
const { busy, run, error } = useAction();
const siteLocale = ref(props.status.siteLocale ?? "en-US");
const tab = ref("general");
const users = ref<Member[]>([]);
const videoPosition = ref(props.status.videoPosition ?? "first"),
  backupRetentionDays = ref(props.status.backupRetentionDays ?? 7),
  hours = ref(props.status.hours ?? 24),
  encrypted = ref(props.status.encrypted ?? true),
  username = ref(""),
  password = ref(""),
  note = ref("");
async function load() {
  if (!props.status.user?.admin) return;
  users.value = (await listUsers()).items;
}
onMounted(() => run(load));
function save() {
  void run(async () => {
    await updateSettings({
      body: {
        locale: siteLocale.value,
        videoPosition: videoPosition.value,
        backupRetentionDays: backupRetentionDays.value,
        hours: hours.value,
        encrypted: encrypted.value,
      },
    });
    note.value = "已保存";
    emit("refresh");
  });
}
function create() {
  void run(async () => {
    await createUser({
      body: {
        username: username.value,
        password: password.value,
      },
    });
    username.value = "";
    password.value = "";
    await load();
  });
}
</script>
<template>
  <main class="admin-page" v-if="status.user?.admin">
    <header class="row">
      <h1>{{ $t("设置") }}</h1>
      <Button @click="back">{{ $t("返回图库") }}</Button>
    </header>
    <div class="stack">
      <p v-if="error" class="error" role="alert">{{ $t(error) }}</p>
      <div
        v-if="status.user?.admin"
        class="switch inline"
        style="justify-self: start"
      >
        <button :aria-pressed="tab === 'general'" @click="tab = 'general'">
          {{ $t("系统设置") }}</button><button
          :aria-pressed="tab === 'members'"
          @click="tab = 'members'"
        >
          {{ $t("成员管理") }}</button
        ><button :aria-pressed="tab === 'storage'" @click="tab = 'storage'">
          {{ $t("存储与加密") }}</button
        ><button :aria-pressed="tab === 'backup'" @click="tab = 'backup'">
          {{ $t("备份与恢复") }}
        </button>
        <button :aria-pressed="tab === 'cdn'" @click="tab = 'cdn'">
          {{ $t("CDN 加速") }}
        </button>
      </div>
      <CdnPanel
        v-if="tab === 'cdn' && status.user?.admin"
        :encrypted="!!status.encrypted"
        @refresh="emit('refresh')"
      />
      <BackupPanel
        v-else-if="tab === 'backup' && status.user?.admin"
        :days="status.backupRetentionDays"
      />
      <template v-else>
        <template v-if="status.user?.admin">
          <hr />
          <form v-if="tab !== 'members'" class="stack" @submit.prevent="save">
            <template v-if="tab === 'general'"
              ><label class="field"
                >{{ $t("默认语言")
                }}<select v-model="siteLocale">
                  <option
                    v-for="(name, key) in languages"
                    :key="key"
                    :value="key"
                  >
                    {{ name }}
                  </option>
                </select></label
              >
              <label class="field"
                >{{ $t("作品集内视频位置")
                }}<select
                  :aria-label="$t('作品集内视频位置')"
                  v-model="videoPosition"
                >
                  <option value="first">{{ $t("视频在前") }}</option>
                  <option value="last">{{ $t("视频在后") }}</option></select
                ><small>{{
                  $t("适用于所有成员，保留单独编排的顺序。")
                }}</small></label
              >
              <label class="field"
                >{{ $t("临时备份保留天数")
                }}<input
                  type="number"
                  required
                  min="1"
                  max="3650"
                  v-model.number="backupRetentionDays"
              /></label>
              <label class="field"
                >{{ $t("新任务后台授权时长（小时）")
                }}<input
                  v-model.number="hours"
                  type="number"
                  required
                  min="1"
                  max="8760"
              /></label> </template
            ><label v-if="tab === 'storage'" class="choice"
              ><input
                type="checkbox"
                v-model="encrypted"
                :disabled="status.fixed"
              />{{ $t("仅加密媒体文件")
              }}<small>{{
                status.fixed
                  ? $t("首次入库后已固定")
                  : $t("切换会结束所有登录会话")
              }}</small></label
            >
            <div class="row">
              <small>{{
                $t(note) || $t("修改时长仅影响后续授权。")
              }}</small><Button type="submit" :disabled="busy">{{
                $t("保存设置")
              }}</Button>
            </div>
          </form>
          <hr />
          <template v-if="tab === 'members'"
            ><h3>{{ $t("成员") }}</h3>
            <div v-for="u in users" :key="u.username" class="row">
              {{ u.username
              }}<small>{{
                u.admin
                  ? $t("管理员")
                  : u.pending
                    ? $t("等待首次登录")
                    : $t("成员")
              }}</small>
            </div>
            <form class="stack" @submit.prevent="create">
              <div class="inline">
                <TextField
                  :label="$t('新用户名')"
                  v-model="username"
                  required
                /><TextField
                  :label="$t('初始密码')"
                  type="password"
                  autocomplete="new-password"
                  :placeholder="$t('1 到 256 个字符')"
                  v-model="password"
                  required
                />
              </div>
              <PasswordHint :password="password" />
              <Button type="submit" :disabled="busy"
                ><Plus />{{ $t("创建账号") }}</Button
              >
            </form>
          </template></template
        ></template
      >
    </div>
  </main>
</template>

<style scoped>
.admin-page {
  max-width: 980px;
  margin: auto;
  padding: clamp(18px, 5vw, 64px);
  min-height: 100dvh;
}
.admin-page header {
  margin-bottom: 32px;
}
.admin-page .switch {
  flex-wrap: wrap;
  gap: 4px;
  max-width: 100%;
}
.admin-page .switch button {
  padding: 12px;
  font-size: 14px;
}
.admin-page form {
  max-width: 640px;
}
.admin-page .inline {
  flex-wrap: wrap;
}
</style>
