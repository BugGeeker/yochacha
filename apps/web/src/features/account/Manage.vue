<script setup lang="ts">
import CompactSelect from "../../shared/CompactSelect.vue";
import { updateSettings } from "@yochacha/api-client";
import Members from "./Members.vue";
import ReleaseFooter from "./ReleaseFooter.vue";
import CdnPanel from "./CdnPanel.vue";
import BackupPanel from "../backup/BackupPanel.vue";
import { ref } from "vue";
import { Button, ArrowLeft } from "@yochacha/ui";
import { useAction } from "../../shared/useAction";
import { type Status } from "@yochacha/api-client";
import { languages, type Locale } from "../../locale";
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
const performance = ref(props.status.performance ?? "auto");
const workers = ref(props.status.workers ?? 2);
const videoPosition = ref(props.status.videoPosition ?? "first"),
  backupRetentionDays = ref(props.status.backupRetentionDays ?? 7),
  hours = ref(props.status.hours ?? 24),
  encrypted = ref(props.status.encrypted ?? true),
  note = ref("");
function save() {
  void run(async () => {
    await updateSettings({
      body: {
        locale: siteLocale.value,
        videoPosition: videoPosition.value,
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
          <label class="setting">
            <span>{{ $t("默认语言") }}</span>
            <CompactSelect :text="languages[siteLocale]">
              <select v-model="siteLocale" :aria-label="$t('默认语言')">
                <option
                  v-for="(name, key) in languages"
                  :key="key"
                  :value="key"
                >
                  {{ name }}
                </option>
              </select>
            </CompactSelect>
          </label>
          <label class="setting">
            <span>{{ $t("作品集内视频位置") }}</span>
            <CompactSelect
              :text="$t(videoPosition === 'first' ? '视频在前' : '视频在后')"
            >
              <select
                :aria-label="$t('作品集内视频位置')"
                v-model="videoPosition"
              >
                <option value="first">{{ $t("视频在前") }}</option>
                <option value="last">{{ $t("视频在后") }}</option>
              </select>
            </CompactSelect>
            <small>{{ $t("适用于所有成员，保留单独编排的顺序。") }}</small>
          </label>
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
          <label class="setting">
            <span>{{ $t("转码性能") }}</span>
            <CompactSelect :text="$t(modes[performance])">
              <select :aria-label="$t('转码性能')" v-model="performance">
                <option v-for="(label, key) in modes" :key="key" :value="key">
                  {{ $t(label) }}
                </option>
              </select>
            </CompactSelect>
            <small>{{
              $t("所有成员共用。视频占用更多资源，内存不足时会减少并发。")
            }}</small>
          </label>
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
        ><label v-if="tab === 'storage'" class="choice"
          ><input
            type="checkbox"
            v-model="encrypted"
            :disabled="status.fixed || status.hasProfileImages"
          />{{ $t("仅加密媒体文件")
          }}<small>{{
            status.fixed
              ? $t("首次入库后已固定")
              : status.hasProfileImages
                ? $t("请先移除所有头像和背景图，再切换存储模式")
                : $t("切换会结束所有登录会话")
          }}</small></label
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
  gap: 2px;
  padding: 4px;
  overflow: auto;
  scrollbar-width: none;
  border-radius: var(--radius-pill);
  background: var(--glass);
  box-shadow:
    inset 0 0 0 1px var(--glass-edge),
    var(--glass-shadow);
}
.settings-tabs button {
  flex: 1 0 auto;
  border-radius: var(--radius-pill);
  min-height: 44px;
  color: var(--muted);
  position: relative;
  padding: 0 12px;
  white-space: nowrap;
  font-size: 14px;
  font-weight: 500;
  outline-offset: -2px;
}
.settings-tabs button:hover {
  background: var(--surface-hover);
}
.settings-tabs button[aria-pressed="true"] {
  background: var(--surface-selected);
  color: var(--fg);
}
.narrow {
  display: none;
}
.preferences {
  gap: 0;
  background: var(--surface-card);
  border-radius: var(--radius-menu);
  border: 1px solid var(--line);
  padding: 0 clamp(12px, 2vw, 22px) 18px;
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
.setting small {
  grid-column: 1/-1;
  font-size: 12px;
  line-height: 1.55;
  padding-bottom: 4px;
}
.setting .compact-select :deep(span) {
  line-height: calc(var(--form-control-height) - 2px);
  font-size: 14px;
}
.setting input[type="number"] {
  height: var(--form-control-height);
  padding: 0 11px;
  font-size: 15px;
  background: var(--surface-input);
  border-color: var(--glass-edge);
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
  .setting .compact-select,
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
    gap: 2px;
  }
  .settings-tabs button {
    padding-inline: 5px;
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
