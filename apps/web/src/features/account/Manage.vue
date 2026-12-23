<script setup lang="ts">
import FpkIpv6Alert from "./FpkIpv6Alert.vue";
import { updateSettings } from "@yochacha/api-client";
import Members from "./Members.vue";
import TranscodeMonitor from "./TranscodeMonitor.vue";
import LibrarySize from "./LibrarySize.vue";
import ReleaseFooter from "./ReleaseFooter.vue";
import CdnPanel from "./CdnPanel.vue";
import BackupPanel from "../backup/BackupPanel.vue";
import { computed, ref, watch } from "vue";
import { Button, ArrowLeft, CheckBoxField, SelectField } from "@yochacha/ui";
import { useAction } from "../../shared/useAction";
import {
  type Performance,
  type PrivacyAction,
  type Status,
} from "@yochacha/api-client";
import { languages, translate, type Locale } from "../../locale";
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
const siteLocale = ref((props.status.siteLocale ?? "en-US") as Locale);
const sections = [
  ["general", "系统设置", "系统"],
  ["members", "成员管理", "成员"],
  ["storage", "存储与加密", "存储"],
  ["backup", "备份与恢复", "备份"],
  ["cdn", "CDN 加速", "CDN"],
] as const;
function selectTab(key: string, event: MouseEvent) {
  tab.value = key;
  note.value = "";
  (event.currentTarget as HTMLButtonElement).scrollIntoView({
    block: "nearest",
    inline: "nearest",
  });
}
const tab = ref("general");
const modes = {
  auto: "自动",
  eco: "节能",
  balanced: "均衡",
  fast: "高性能",
  custom: "自定义",
} as const;
const languageOptions = Object.entries(languages).map(([value, label]) => ({
  value: value as Locale,
  label,
}));
const videoPositionOptions = computed<
  { value: "first" | "last"; label: string }[]
>(() => [
  { value: "first", label: translate("视频在前") },
  { value: "last", label: translate("视频在后") },
]);
const importTitles = ref(
  props.status.cleanImportTitles === false ? "keep" : "clean",
);
const importTitleOptions = computed(() => [
  { value: "clean", label: translate("自动精简") },
  { value: "keep", label: translate("保留原名") },
]);
// Refresh untouched fields when another administrator saves a change. Do not
// send stale privacy values when saving an unrelated system setting.
const savedAutoHide = computed(() => props.status.autoHideGallery ?? true);
const savedAction = computed(() => props.status.privacyAction ?? "hide");
const autoHideGallery = ref(savedAutoHide.value);
const privacyAction = ref<PrivacyAction>(savedAction.value);
watch(savedAutoHide, (value) => (autoHideGallery.value = value));
watch(savedAction, (value) => (privacyAction.value = value));
const privacyOptions = computed<{ value: PrivacyAction; label: string }[]>(
  () => [
    { value: "hide", label: translate("快速隐藏") },
    { value: "blur", label: translate("模糊图片") },
  ],
);
const performanceOptions = computed(() =>
  (Object.entries(modes) as [Performance, string][]).map(([value, label]) => ({
    value,
    label: translate(label),
  })),
);
const performance = ref<Performance>(props.status.performance ?? "auto");
const workers = ref(props.status.workers ?? 2);
const videoPosition = ref(props.status.videoPosition ?? "first"),
  backupRetentionDays = ref(props.status.backupRetentionDays ?? 7),
  hours = ref(props.status.hours ?? 24),
  encrypted = ref(props.status.encrypted ?? true),
  note = ref("");
function setLocale(value: Locale) {
  siteLocale.value = value;
  note.value = "";
}
function setVideoPosition(value: "first" | "last") {
  videoPosition.value = value;
  note.value = "";
}
function setPerformance(value: Performance) {
  performance.value = value;
  note.value = "";
}
function save() {
  void run(async () => {
    await updateSettings({
      body: {
        locale: siteLocale.value,
        videoPosition: videoPosition.value,
        privacyAction:
          privacyAction.value === savedAction.value
            ? undefined
            : privacyAction.value,
        autoHideGallery:
          autoHideGallery.value === savedAutoHide.value
            ? undefined
            : autoHideGallery.value,
        cleanImportTitles: importTitles.value === "clean",
        backupRetentionDays: backupRetentionDays.value,
        hours: hours.value,
        performance: performance.value,
        workers: performance.value === "custom" ? workers.value : undefined,
        encrypted: encrypted.value,
      },
    });
    note.value = "已保存";
    emit("refresh");
  });
}
</script>
<template>
  <main class="admin-page" v-if="status.user?.admin">
    <header class="row">
      <h1>{{ $t("设置") }}</h1>
      <Button variant="ghost" @click="back"
        ><ArrowLeft />{{ $t("返回图库") }}</Button
      >
    </header>
    <div class="stack">
      <p v-if="error" class="error" role="alert">{{ $t(error) }}</p>
      <nav class="settings-tabs" :aria-label="$t('设置')">
        <button
          v-for="[key, label, short] of sections"
          :key="key"
          :aria-pressed="tab === key"
          :aria-label="$t(label)"
          @click="selectTab(key, $event)"
        >
          <span class="wide">{{ $t(label) }}</span><span class="narrow">{{
            $t(short)
          }}</span>
        </button>
      </nav>
      <FpkIpv6Alert v-if="tab === 'general'" :status="status" />
      <CdnPanel
        v-if="tab === 'cdn' && status.user?.admin"
        :encrypted="!!status.encrypted"
        @refresh="emit('refresh')"
      />
      <BackupPanel
        v-else-if="tab === 'backup' && status.user?.admin"
        :days="status.backupRetentionDays"
      />
      <Members v-else-if="tab === 'members'" />
      <form
        v-else
        class="stack preferences"
        @submit.prevent="save"
        @input="note = ''"
      >
        <template v-if="tab === 'general'">
          <div class="setting">
            <span>{{ $t("默认语言") }}</span>
            <SelectField
              :label="$t('默认语言')"
              :options="languageOptions"
              :model-value="siteLocale"
              @update:model-value="setLocale"
            />
          </div>
          <div class="setting">
            <span>{{ $t("顶部按钮行为") }}</span>
            <SelectField
              :label="$t('顶部按钮行为')"
              :options="privacyOptions"
              v-model="privacyAction"
              @update:model-value="note = ''"
            />
            <small>{{
              $t("适用于所有成员。Shift + Esc 始终快速隐藏画廊。")
            }}</small>
          </div>
          <div class="setting">
            <span id="auto-hide-label">{{ $t("后台自动隐藏画廊") }}</span>
            <button
              type="button"
              class="auto-hide"
              role="switch"
              aria-labelledby="auto-hide-label"
              aria-describedby="auto-hide-hint"
              :aria-checked="autoHideGallery"
              @click="
                autoHideGallery = !autoHideGallery;
                note = '';
              "
            ></button>
            <small id="auto-hide-hint">{{
              $t(
                "适用于所有成员。关闭后，从后台返回时通过会话校验即可继续浏览。手动隐藏仍然有效。",
              )
            }}</small>
          </div>
          <div class="setting">
            <span>{{ $t("作品集内视频位置") }}</span>
            <SelectField
              :label="$t('作品集内视频位置')"
              :options="videoPositionOptions"
              :model-value="videoPosition"
              @update:model-value="setVideoPosition"
            />
            <small>{{ $t("适用于所有成员，保留单独编排的顺序。") }}</small>
          </div>
          <div class="setting">
            <span>{{ $t("导入时的作品集名称") }}</span>
            <SelectField
              :label="$t('导入时的作品集名称')"
              :options="importTitleOptions"
              v-model="importTitles"
              @update:model-value="note = ''"
            />
            <small>{{
              $t("自动精简会去掉名称末尾的数量和容量，如 70P1V 2G。")
            }}</small>
          </div>
          <label class="setting">
            <span>{{ $t("临时备份保留天数") }}</span>
            <input
              type="number"
              inputmode="numeric"
              required
              min="1"
              max="3650"
              v-model.number="backupRetentionDays"
            />
          </label>
          <div class="setting">
            <span>{{ $t("转码性能") }}</span>
            <SelectField
              :label="$t('转码性能')"
              :options="performanceOptions"
              :model-value="performance"
              @update:model-value="setPerformance"
            />
            <small>{{
              $t("所有成员共用。视频占用更多资源，内存不足时会减少并发。")
            }}</small>
          </div>
          <label class="setting" v-if="performance === 'custom'">
            <span>{{ $t("并发上限") }}</span>
            <input
              type="number"
              required
              min="1"
              max="8"
              step="1"
              v-model.number="workers"
              :aria-label="$t('并发上限')"
            />
            <small
              >{{ $t("本机并发上限") }} · {{ status.parallelism }} ·
              {{ $t("保存后对后续调度生效。") }}</small
            >
          </label>
          <TranscodeMonitor :fast="performance === 'fast'" />
          <label class="setting">
            <span>{{ $t("新任务后台授权时长（小时）") }}</span>
            <input
              type="number"
              inputmode="numeric"
              :aria-label="$t('新任务后台授权时长（小时）')"
              v-model.number="hours"
              required
              min="1"
              max="8760"
            />
            <small>{{ $t("修改时长仅影响后续授权。") }}</small>
          </label> </template
        ><CheckBoxField
          v-if="tab === 'storage'"
          v-model="encrypted"
          class="choice"
          :disabled="status.fixed || status.hasProfileImages"
          ><span
            >{{ $t("仅加密媒体文件")
            }}<small>{{
              status.fixed
                ? $t("首次入库后已固定")
                : status.hasProfileImages
                  ? $t("请先移除所有头像和背景图，再切换存储模式")
                  : $t("切换会结束所有登录会话")
            }}</small></span
          ></CheckBoxField
        >
        <div class="row save-row">
          <small role="status">{{ $t(note) }}</small><Button
            variant="primary"
            type="submit"
            :disabled="busy"
            >{{ $t("保存设置") }}</Button
          >
        </div>
      </form>
      <LibrarySize v-if="tab === 'storage'" />
    </div>
    <ReleaseFooter :version="status.version" :tag="status.updateTag" />
  </main>
</template>

<style scoped>
.admin-page {
  max-width: 840px;
  margin: auto;
  padding: max(18px, env(safe-area-inset-top))
    max(18px, env(safe-area-inset-right)) max(36px, env(safe-area-inset-bottom))
    max(18px, env(safe-area-inset-left));
  min-height: 100dvh;
  overflow-wrap: anywhere;
}
.admin-page header {
  margin: 6px 0 18px;
}
.admin-page h1 {
  font-size: 23px;
}
.admin-page header .btn {
  color: var(--muted);
  padding-inline: 8px;
  font-size: 13px;
}
.admin-page .stack {
  grid-template-columns: minmax(0, 1fr);
}
.settings-tabs {
  display: flex;
  gap: 20px;
  overflow: auto;
  scrollbar-width: none;
  border-bottom: 1px solid var(--line);
}
.settings-tabs button {
  flex: none;
  min-height: 44px;
  color: var(--muted);
  position: relative;
  padding: 0 3px;
  white-space: nowrap;
  font-size: 14px;
  font-weight: 500;
  outline-offset: -2px;
}
.settings-tabs button[aria-pressed="true"] {
  color: var(--fg);
}
.settings-tabs button[aria-pressed="true"]::after {
  content: "";
  position: absolute;
  inset: auto 0 0;
  height: 2px;
  border-radius: 2px;
  background: var(--accent);
}
.narrow {
  display: none;
}
.preferences {
  gap: 0;
}
.setting {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 118px;
  align-items: center;
  gap: 2px 16px;
  min-height: 66px;
  padding: 11px 0;
  border-bottom: 1px solid var(--line);
  font-size: 14px;
}
.auto-hide {
  grid-column: 2;
  grid-row: 1;
  justify-self: end;
  display: flex;
  align-items: center;
  width: 44px;
  height: 26px;
  padding: 3px;
  border: 0;
  border-radius: 16px;
  background: var(--muted);
  cursor: pointer;
}
.auto-hide::before {
  content: "";
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: white;
}
.auto-hide[aria-checked="true"] {
  justify-content: flex-end;
  background: var(--button);
}
.setting small {
  grid-column: 1/-1;
  font-size: 12px;
  line-height: 1.55;
  padding-bottom: 4px;
}
.setting :deep(.yo-select-trigger) {
  width: 100%;
  min-height: var(--form-control-height);
  font-size: 14px;
}
.setting input[type="number"] {
  height: var(--form-control-height);
  padding: 0 11px;
  font-size: 15px;
  background: #ffffff05;
  border-color: var(--line);
  font-variant-numeric: tabular-nums;
}
.save-row {
  margin-top: 24px;
}
.save-row small {
  color: var(--accent);
}
.admin-page :deep(.inline) {
  flex-wrap: wrap;
}
.admin-page :deep(.stack > *) {
  min-width: 0;
}
@media (min-width: 721px) {
  .admin-page {
    padding: 56px 40px;
  }
  .setting {
    grid-template-columns: minmax(0, 1fr) 170px;
    gap: 0 20px;
    padding-block: 16px;
  }
  .setting small {
    grid-column: 1;
  }
  .setting :deep(.yo-select-trigger),
  .setting .auto-hide,
  .setting input {
    grid-column: 2;
    grid-row: 1/3;
  }
}
@media (max-width: 720px) {
  .admin-page header {
    margin: 0 0 12px;
  }
  .admin-page > .stack {
    row-gap: 10px;
  }
  .settings-tabs {
    justify-content: space-between;
    gap: 8px;
  }
  .settings-tabs button {
    flex: 1 0 auto;
    font-size: 13px;
  }
  .wide {
    display: none;
  }
  .narrow {
    display: inline;
  }
  .setting input[type="number"] {
    font-size: 16px;
  }
  .preferences .save-row :deep(.btn) {
    width: 100%;
    justify-content: center;
  }
  .save-row {
    display: grid;
    grid-template-columns: 1fr;
    margin-top: 20px;
  }
  .save-row small:empty {
    display: none;
  }
  .save-row small {
    text-align: center;
  }
  .admin-page :deep(.choice) {
    flex-wrap: wrap;
  }
  .admin-page :deep(.choice small) {
    width: 100%;
  }
  .admin-page :deep(.btn) {
    white-space: normal;
  }
}
@media (max-width: 380px) {
  .settings-tabs {
    gap: 2px;
  }
  .settings-tabs button {
    font-size: 12px;
    padding-inline: 2px;
  }
  .setting {
    gap: 2px 10px;
    grid-template-columns: minmax(0, 1fr) 110px;
  }
}
</style>
