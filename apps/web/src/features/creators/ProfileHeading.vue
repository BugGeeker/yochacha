<script setup lang="ts">
import { computed, ref } from "vue";
import type { Creator } from "@yochacha/api-client";
import { PencilLine } from "@yochacha/ui";
import ProfileAvatar from "./ProfileAvatar.vue";
import { picture, position } from "./photos";
const props = defineProps<{ entry: Creator; studio: boolean }>();
defineEmits<{ edit: [] }>();
const failed = ref("");
const background = computed(() => picture(props.entry.profile.background));
</script>
<template>
  <div
    class="profile-heading"
    :class="{ banner: background && background.src !== failed }"
  >
    <img
      v-if="background && background.src !== failed"
      :key="background.src"
      class="background"
      :src="background.src"
      :style="position(background)"
      alt=""
      @error="failed = background.src"
    />
    <ProfileAvatar
      :studio="studio"
      :name="entry.name"
      :photo="picture(entry.profile.avatar)"
    />
    <div class="who">
      <h1 :title="entry.name">{{ entry.name }}</h1>
      <small
        ><template v-if="studio"
          >{{
            $t("{count} 位创作者", { count: entry.profile.related })
          }}
          · </template
        >{{ $t("共 {count} 个作品集", { count: entry.count })
        }}<template v-if="!studio && entry.profile.related">
          ·
          {{ $t("{count} 个厂牌", { count: entry.profile.related }) }}</template
        ></small
      >
    </div>
    <button
      type="button"
      class="profile-edit"
      :title="studio ? $t('编辑厂牌') : $t('编辑创作者')"
      :aria-label="studio ? $t('编辑厂牌') : $t('编辑')"
      @click="$emit('edit')"
    >
      <span><PencilLine /></span>
    </button>
  </div>
</template>
<style scoped>
.profile-heading {
  --portrait: 76px;
  display: flex;
  gap: 20px;
  align-items: center;
  position: relative;
  isolation: isolate;
  margin-bottom: 22px;
}
.banner {
  --portrait: 94px;
  min-height: clamp(218px, 18vw, 286px);
  padding: 75px 34px 32px;
  border-radius: var(--radius-menu);
  overflow: hidden;
  align-items: flex-end;
  background: var(--panel);
}
.background,
.banner:before {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  z-index: -2;
}
.banner:before {
  content: "";
  z-index: -1;
  background:
    linear-gradient(0deg, #090a0df2, transparent 80%),
    linear-gradient(90deg, #090a0d6b, transparent 78%);
}
.who {
  min-width: 0;
  overflow-wrap: anywhere;
}
h1 {
  font-size: 26px;
  line-height: 1.26;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  margin-bottom: 6px;
}
small {
  color: var(--muted);
  font-size: 14px;
  text-wrap: balance;
  font-variant-numeric: tabular-nums;
}
.banner h1 {
  font-size: 32px;
}
.banner .who {
  margin-bottom: 6px;
  color: white;
  text-shadow: 0 1px 6px #0008;
}
.banner small {
  color: #f2f2f6;
}
.banner :deep(.profile-avatar) {
  box-shadow:
    0 0 0 2px #ffffff65,
    0 3px 10px #0004;
}
.profile-edit {
  display: grid;
  place-items: center;
  flex: none;
  margin-left: auto;
  width: 44px;
  height: 44px;
  border-radius: 50%;
  color: #c3c4ce;
}
.profile-edit span {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  border-radius: 50%;
  background: #ffffff0c;
}
.profile-edit svg {
  width: 15px;
  height: 15px;
}
.banner .profile-edit {
  position: absolute;
  top: 10px;
  right: 12px;
  color: white;
}
.banner .profile-edit span {
  background: var(--glass);
  -webkit-backdrop-filter: var(--glass-filter);
  backdrop-filter: var(--glass-filter);
  box-shadow: inset 0 0 0 1px var(--glass-edge);
}
.profile-edit:is(:hover, :focus-visible) span {
  background: #303138;
  color: white;
}
@media (max-width: 640px) {
  .profile-heading {
    --portrait: 58px;
    gap: 13px;
    margin-bottom: 16px;
  }
  h1 {
    font-size: 20px;
  }
  .banner {
    --portrait: 64px;
    min-height: 165px;
    padding: 52px 18px 18px;
    border-radius: 13px;
  }
  .banner h1 {
    font-size: 22px;
  }
  .banner .who {
    margin-bottom: 0;
  }
  small {
    font-size: 12px;
    display: block;
  }
  .profile-edit span {
    width: 30px;
    height: 30px;
  }
  .banner .profile-edit {
    top: 4px;
    right: 5px;
  }
}
</style>
