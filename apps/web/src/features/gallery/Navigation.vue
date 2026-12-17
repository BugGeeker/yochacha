<script setup lang="ts">
import {
  skinTone,
  skinTones,
  chooseSkinTone,
  skinToneError,
  type SkinTone,
} from "../../skinTone";
import CompactSelect from "../../shared/CompactSelect.vue";
import { locale, languages, saveLocale } from "../../locale";
const expanded = ref(false),
  failure = ref("");
function selectSkinTone(event: Event) {
  const select = event.target as HTMLSelectElement;
  void chooseSkinTone(select.value as SkinTone);
}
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
import { computed, ref, nextTick, watch } from "vue";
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
const identity = ref<HTMLButtonElement>();
watch(expanded, async (open) => {
  if (open) {
    await nextTick();
    identity.value?.scrollIntoView({ block: "nearest" });
  }
});
const visibleLinks = computed(() =>
  links.filter((l) => l.key !== "shared" || props.hasShared),
);
</script>
<template>
  <aside class="sidebar" :class="{ mobile }" @click="emit('hide')">
    <Mark :version="status.version" />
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
        <label class="row preference"
          >{{ $t("语言")
          }}<CompactSelect :text="languages[locale]"
            ><select
              :aria-label="$t('语言')"
              :value="locale"
              @change="selectLanguage"
            >
              <option v-for="(name, key) in languages" :key="key" :value="key">
                {{ name }}
              </option>
            </select></CompactSelect
          ></label
        >
        <label class="row preference skin-tone">
          {{ $t("肤色优化") }}
          <CompactSelect :text="$t(skinTones[skinTone])">
            <select
              :aria-label="$t('肤色优化')"
              :value="skinTone"
              @change="selectSkinTone"
            >
              <option v-for="(name, key) in skinTones" :key="key" :value="key">
                {{ $t(name) }}
              </option>
            </select>
          </CompactSelect>
        </label>
        <small v-if="skinToneError" role="alert">{{ $t("保存失败") }}</small>
        <small v-if="failure" role="alert">{{ $t(failure) }}</small>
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
        ref="identity"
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
.account {
  min-width: 0;
  grid-template-columns: minmax(0, 1fr);
}
.profile {
  --control: 114px;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  padding: 4px 12px;
  background: var(--surface-card);
  border: 1px solid var(--line);
  border-radius: var(--radius-menu);
  gap: 2px;
  font-size: 13px;
}
.profile:lang(en),
.profile:lang(ja) {
  --control: 154px;
}
.profile > button {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 44px;
  text-align: left;
}
.profile > button:hover {
  color: var(--accent);
}
.profile > button:first-child {
  border-bottom: 1px solid var(--line);
  margin-bottom: 4px;
}
.profile .row {
  flex-wrap: wrap;
  gap: 0 6px;
  min-height: 44px;
}
.profile .compact-select {
  width: var(--control);
  max-width: 100%;
  margin-left: auto;
}
.profile small {
  white-space: normal;
  line-height: 1.55;
  font-size: 12px;
}
@media (max-width: 870px) {
  .sidebar {
    width: min(320px, calc(100vw - 36px));
    padding: max(16px, env(safe-area-inset-top)) 12px
      max(10px, env(safe-area-inset-bottom));
    overscroll-behavior: contain;
  }
  .profile {
    padding-inline: 14px;
  }
  .profile:lang(en) .row,
  .profile:lang(ja) .row {
    gap: 0 4px;
  }
}
@media (max-width: 375px) {
  .profile:lang(en) .row,
  .profile:lang(ja) .row {
    display: grid;
    grid-template-columns: 1fr;
    gap: 1px;
    padding-top: 6px;
  }
  .profile:lang(en) .row > :last-child,
  .profile:lang(ja) .row > :last-child {
    width: 100%;
  }
}
</style>
