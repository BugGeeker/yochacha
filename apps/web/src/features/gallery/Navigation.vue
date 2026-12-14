<script setup lang="ts">
import { locale, languages, saveLocale } from "../../locale";
import { useReadingQuality } from "../media/useReadingQuality";
const { quality, choose, temporary } = useReadingQuality();
const expanded = ref(false),
  failure = ref("");
async function selectLanguage(event: Event) {
  const input = event.target as HTMLSelectElement;
  try {
    await saveLocale(input.value);
    failure.value = "";
  } catch {
    input.value = locale.value;
    failure.value = "保存失败";
  }
}
import { computed, ref } from "vue";
import {
  Mark,
  Layers,
  Tag,
  KeyRound,
  Settings,
  LockKeyhole,
  ShieldCheck,
  HardDrive,
  LogOut,
} from "@yochacha/ui";
import type { Account, Status, Card } from "@yochacha/api-client";
import type { Mode } from "./useGalleryRoute";
import { links } from "./navigation";
const props = defineProps<{
  mobile: boolean;
  mode: Mode;
  hasShared: boolean;
  tags: string[];
  album?: Card;
  status: Status;
  user: Account;
}>();
const selected = defineModel<string[]>("selected", { required: true });
const emit = defineEmits<{
  leave: [lock: boolean];
  hide: [];
  navigate: [mode: Mode];
  manage: [panel: "settings" | "security" | "jobs"];
}>();
const visibleLinks = computed(() =>
  links.filter((l) => l.key !== "shared" || props.hasShared),
);
</script>
<template>
  <aside class="sidebar" :class="{ mobile }" @click="emit('hide')">
    <Mark />
    <nav>
      <small>{{ $t("媒体库") }}</small>
      <button
        v-for="l in visibleLinks"
        :key="l.key"
        :class="{ active: mode === l.key }"
        @click="emit('navigate', l.key)"
      >
        <component :is="l.icon" />{{ $t(l.title) }}
      </button>
      <button @click="emit('manage', 'jobs')">
        <Layers />{{ $t("处理任务") }}
      </button>
    </nav>
    <nav v-if="tags.length && mode !== 'shared' && !album" class="taglist">
      <small>{{ $t("标签") }}</small>
      <button
        v-for="tag in tags"
        :key="tag"
        :class="{ active: selected.includes(tag) }"
        @click="
          selected = selected.includes(tag)
            ? selected.filter((t) => t !== tag)
            : [...selected, tag]
        "
      >
        <Tag /><span class="truncate">{{ tag }}</span>
      </button>
    </nav>
    <nav class="account" @keydown.esc="expanded = false">
      <button v-if="user.admin" @click="emit('manage', 'settings')">
        <Settings />{{ $t("设置") }}
      </button>
      <div v-if="expanded" class="profile" @click.stop>
        <button
          @click="
            expanded = false;
            emit('hide');
            emit('manage', 'security');
          "
        >
          <KeyRound />{{ $t("账号安全") }}
        </button>
        <label class="row"
          >{{ $t("语言")
          }}<select :value="locale" @change="selectLanguage">
            <option v-for="(name, key) in languages" :key="key" :value="key">
              {{ name }}
            </option>
          </select></label
        >
        <small v-if="failure" role="alert">{{ $t(failure) }}</small>
        <section class="field quality-field">
          <div class="row">
            <span>{{ $t("连续阅读画质") }}</span>
            <div
              role="group"
              :aria-label="$t('连续阅读画质')"
              class="switch inline"
            >
              <button
                :aria-pressed="quality === 'optimized'"
                @click="choose('optimized')"
              >
                {{ $t("优化版") }}
              </button>
              <button
                :aria-pressed="quality === 'original'"
                @click="choose('original')"
              >
                {{ $t("原图") }}
              </button>
            </div>
          </div>
          <small
            >{{ temporary ? $t("仅本次有效") : $t("仅此浏览器，即时生效")
            }}{{
              $t("。点开图片优先加载原图，原图已清理时显示最高画质版本。")
            }}</small
          >
        </section>

        <button
          @click="
            expanded = false;
            emit('hide');
            emit('leave', true);
          "
        >
          <LockKeyhole />{{ $t("锁定所有设备") }}
        </button>
        <button
          @click="
            expanded = false;
            emit('hide');
            emit('leave', false);
          "
        >
          <LogOut />{{ $t("退出登录") }}
        </button>
      </div>
      <button
        class="identity"
        :aria-label="$t('个人菜单')"
        :aria-expanded="expanded"
        @click.stop="expanded = !expanded"
      >
        <span class="avatar">{{
          user.username.slice(0, 1).toUpperCase()
        }}</span><span class="truncate"
          >{{ user.username
          }}<small
            ><component :is="status.encrypted ? ShieldCheck : HardDrive" />{{
              status.encrypted ? $t("媒体已加密") : $t("普通存储")
            }}</small
          ></span
        >
      </button>
    </nav>
  </aside>
</template>
<style scoped>
.account .identity {
  min-height: 58px;
  border-top: 1px solid var(--line);
}
.profile {
  display: grid;
  padding: 10px;
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 12px;
  gap: 8px;
  font-size: 13px;
}
.profile > button {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 40px;
  text-align: left;
}
.profile > button:hover {
  color: var(--accent);
}
.profile select {
  width: auto;
  max-width: 65%;
}
.quality-field .row {
  flex-wrap: wrap;
  gap: 8px;
}
.profile small {
  white-space: normal;
}
</style>
