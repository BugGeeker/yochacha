<script setup lang="ts">
import {
  createCreator,
  createStudio,
  renameStudio,
  deleteStudio,
  renameCreator,
  deleteCreator,
  type Creator,
} from "@yochacha/api-client";
import { computed, onUnmounted, ref } from "vue";
import {
  Notice,
  Button,
  Modal,
  ConfirmDialog,
  UserRound,
  Folder,
  TextField,
  Camera,
  Image,
  Check,
  Trash2,
} from "@yochacha/ui";
import { useAction } from "../../shared/useAction";
import {
  picture,
  change,
  changed,
  position,
  type Picture,
  type Slot,
} from "./photos";
import PhotoCrop from "./PhotoCrop.vue";
import ProfileAvatar from "./ProfileAvatar.vue";
const props = defineProps<{ creator?: Creator; studio?: boolean }>();
const emit = defineEmits<{ close: []; done: [id?: string] }>();
const creator = props.creator;
const profile = creator?.profile;
const name = ref(creator?.name ?? "");
const images = ref<Record<Slot, Picture | undefined>>({
  avatar: picture(profile?.avatar),
  background: picture(profile?.background),
});
const crop = ref<{ slot: Slot; photo: Picture }>();
const { run, busy, error } = useAction();
const picker = ref<HTMLInputElement>();
const confirm = ref<"discard" | "remove">();
const urls = new Set<string>();
let slot: Slot = "avatar";
function choose(next: Slot) {
  slot = next;
  picker.value?.click();
}
function load() {
  const input = picker.value!;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  error.value = "";
  if (
    !file.size ||
    file.size > 10 * 1024 * 1024 ||
    !["image/jpeg", "image/png", "image/webp"].includes(file.type)
  ) {
    error.value =
      "请使用不超过 10 MB 和 2400 万像素的静态 JPG、PNG 或 WebP 图片";
    return;
  }
  const src = URL.createObjectURL(file);
  urls.add(src);
  crop.value = { slot, photo: { src, file, x: 50, y: 50, zoom: 100 } };
}
function release(pic?: Picture) {
  if (pic && urls.delete(pic.src)) URL.revokeObjectURL(pic.src);
}
onUnmounted(() => urls.forEach((url) => URL.revokeObjectURL(url)));
function finish(photo?: Picture) {
  const editing = crop.value!;
  const old = images.value[editing.slot];
  if (photo) {
    if (old?.src !== photo.src) release(old);
    images.value[editing.slot] = photo;
  } else if (editing.photo.src !== old?.src) release(editing.photo);
  crop.value = undefined;
}
function clear(key: Slot) {
  release(images.value[key]);
  images.value[key] = undefined;
}
const dirty = computed(
  () =>
    name.value.trim() !== (creator?.name ?? "") ||
    changed(images.value.avatar, profile?.avatar) ||
    changed(images.value.background, profile?.background),
);
function dismiss() {
  if (busy.value) return;
  if (crop.value) finish();
  else if (confirm.value) confirm.value = undefined;
  else if (dirty.value) confirm.value = "discard";
  else emit("close");
}
function save() {
  void run(async () => {
    const body = {
      name: name.value.trim(),
      revision: profile?.revision,
      avatar: await change(images.value.avatar, profile?.avatar),
      background: await change(images.value.background, profile?.background),
    };
    if (creator) {
      await (props.studio ? renameStudio : renameCreator)({
        id: creator.id,
        body,
      });
      emit("done", creator.id);
    } else {
      const result = await (props.studio ? createStudio : createCreator)({
        body,
      });
      emit("done", result.id);
    }
  });
}
function remove() {
  if (confirm.value === "discard") {
    emit("close");
    return;
  }
  if (!creator || !profile || confirm.value !== "remove") return;
  void run(async () => {
    await (props.studio ? deleteStudio : deleteCreator)({
      id: creator.id,
      query: { revision: profile.revision },
    });
    emit("done");
  });
}
</script>
<template>
  <Modal
    :open="true"
    :title="
      crop
        ? crop.slot === 'avatar'
          ? $t('调整头像')
          : $t('调整背景图')
        : studio
          ? creator
            ? $t('编辑厂牌')
            : $t('新建厂牌')
          : creator
            ? $t('编辑创作者')
            : $t('新建创作者')
    "
    :busy="busy"
    @update:open="dismiss"
  >
    <div class="profile-editor">
      <PhotoCrop
        v-if="crop"
        :source="crop.photo"
        :background="crop.slot === 'background'"
        :studio="studio"
        @cancel="finish()"
        @done="finish"
      />
      <form v-else class="stack" @submit.prevent="save">
        <input
          ref="picker"
          type="file"
          accept="image/png,image/jpeg,image/webp"
          hidden
          @change="load"
        />
        <TextField
          :label="studio ? $t('厂牌名称') : $t('创作者名称')"
          v-model="name"
          autocomplete="off"
          required
          :disabled="busy"
        />
        <small v-if="creator">{{
          studio
            ? $t("更名将同步到该厂牌的所有作品集。")
            : $t("更名将同步到该创作者名下的所有作品集。")
        }}</small>
        <fieldset :disabled="busy">
          <legend>{{ $t("头像") }}</legend>
          <div class="inline controls">
            <ProfileAvatar
              :name="name"
              :studio="studio"
              :photo="images.avatar"
            />
            <Button variant="ghost" @click="choose('avatar')"
              ><Camera />{{
                images.avatar ? $t("更换头像") : $t("上传头像")
              }}</Button
            >
            <template v-if="images.avatar">
              <Button
                variant="ghost"
                :aria-label="$t('调整头像')"
                @click="crop = { slot: 'avatar', photo: images.avatar }"
                >{{ $t("调整") }}</Button
              >
              <Button
                variant="ghost"
                class="clear-photo"
                :title="$t('移除头像')"
                :aria-label="$t('移除头像')"
                @click="clear('avatar')"
                ><Trash2
              /></Button>
            </template>
          </div>
        </fieldset>
        <fieldset :disabled="busy">
          <legend>{{ $t("背景图") }}</legend>
          <div v-if="images.background" class="background-sample">
            <img
              :src="images.background.src"
              alt=""
              :style="position(images.background)"
            />
          </div>
          <div class="inline controls">
            <Button variant="ghost" @click="choose('background')"
              ><Image />{{
                images.background ? $t("更换背景") : $t("上传背景")
              }}</Button
            >
            <template v-if="images.background">
              <Button
                variant="ghost"
                @click="crop = { slot: 'background', photo: images.background }"
                >{{ $t("调整位置") }}</Button
              >
              <Button
                variant="ghost"
                class="clear-photo"
                :title="$t('移除背景图')"
                :aria-label="$t('移除背景图')"
                @click="clear('background')"
                ><Trash2
              /></Button>
            </template>
          </div>
        </fieldset>
        <small>{{ $t("图片仅自己可见。未设置头像时显示名称首字。") }}</small>
        <Notice v-if="error" tone="error">{{ $t(error) }}</Notice>
        <div class="profile-actions inline">
          <Button
            v-if="creator?.count === 0"
            class="remove"
            :disabled="busy"
            variant="ghost"
            @click="
              error = '';
              confirm = 'remove';
            "
            >{{ $t("移除空目录") }}</Button
          >
          <Button :disabled="busy" @click="dismiss">{{ $t("取消") }}</Button>
          <Button
            type="submit"
            :loading="busy"
            :disabled="!name.trim()"
            variant="primary"
            ><Check />{{ $t("保存") }}</Button
          >
        </div>
      </form>
    </div>
    <ConfirmDialog
      v-if="confirm"
      :title="$t(confirm === 'discard' ? '放弃修改' : '移除空目录')"
      :subject="
        confirm === 'remove' ? creator?.name : name.trim() || creator?.name
      "
      :icon="studio ? Folder : UserRound"
      :confirm-label="$t(confirm === 'discard' ? '放弃修改' : '移除空目录')"
      :trash="confirm === 'remove'"
      :busy="busy"
      :error="confirm === 'remove' && error ? $t(error) : undefined"
      @cancel="confirm = undefined"
      @confirm="remove"
    >
      <p>
        {{
          $t(
            confirm === "discard"
              ? "放弃尚未保存的修改？"
              : "移除空目录及其头像和背景图？",
          )
        }}
      </p>
    </ConfirmDialog>
  </Modal>
</template>
<style>
.modal:has(.profile-editor) {
  width: min(100%, 530px);
  overscroll-behavior: contain;
}
.profile-editor {
  --portrait: 64px;
  --action-height: 36px;
}
.modal:has(.profile-editor) > header {
  margin-bottom: 14px;
}
.profile-editor .btn {
  gap: 6px;
  min-height: var(--action-height);
  min-width: var(--action-height);
}
.profile-editor fieldset {
  border: none;
  min-width: 0;
  padding: 0;
  margin: 0;
}
.profile-editor legend {
  font-size: 13px;
  color: #c4c5cf;
  margin-bottom: 9px;
}
.profile-editor .controls {
  flex-wrap: wrap;
  gap: 8px;
}
.profile-editor .controls .profile-avatar {
  margin-right: 6px;
}
.profile-editor .controls .btn {
  padding-inline: 12px;
}
.profile-editor .controls .btn:first-of-type {
  color: var(--fg);
}
.profile-editor .controls svg {
  width: 15px;
  height: 15px;
}
.profile-editor .controls .clear-photo {
  padding: 0;
  margin-left: auto;
  color: var(--muted);
}
.profile-editor .controls .clear-photo:hover {
  color: #ffada9;
  background: #ff817412;
}
.profile-editor .profile-actions {
  padding-top: 16px;
  border-top: 1px solid var(--line);
  justify-content: flex-end;
  flex-wrap: wrap;
}
.profile-editor .profile-actions .btn {
  min-height: max(40px, var(--action-height));
  min-width: 88px;
  font-size: 14px;
}
.profile-actions .remove {
  color: #ffada9;
  margin-right: auto;
}
.background-sample {
  position: relative;
  overflow: hidden;
  background: #101114;
  margin-bottom: 8px;
  border-radius: 10px;
  aspect-ratio: 3.6;
}
.background-sample img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
@media (max-width: 870px), (pointer: coarse) {
  .profile-editor {
    --action-height: 44px;
  }
  .modal:has(.profile-editor) > header .icon {
    min-width: 44px;
    min-height: 44px;
    margin-right: -8px;
  }
  .profile-editor .controls .btn {
    font-size: 13px;
  }
}
@media (max-width: 640px) {
  .positioner:has(.profile-editor) {
    padding: 0;
    align-items: end;
  }
  .modal:has(.profile-editor) {
    width: 100%;
    border-radius: var(--radius-dialog) var(--radius-dialog) 0 0;
    max-height: 96dvh;
    padding: 18px 18px calc(16px + env(safe-area-inset-bottom));
  }
  .profile-editor {
    --portrait: 56px;
  }
  .modal:has(.profile-editor) > header {
    margin: -6px 0 12px;
  }
  .profile-editor .profile-actions {
    position: sticky;
    bottom: calc(-16px - env(safe-area-inset-bottom));
    background: var(--surface-dialog);
    padding: 12px 0 calc(16px + env(safe-area-inset-bottom));
    margin-bottom: calc(-16px - env(safe-area-inset-bottom));
    z-index: 1;
  }
  .profile-editor .profile-actions .btn {
    flex: 1 1 auto;
    min-height: 46px;
  }
  .profile-editor .profile-actions .btn:not(.danger, .remove) {
    flex-basis: 0;
  }
  .profile-editor .profile-actions .remove {
    flex-basis: 100%;
  }
  .profile-editor .controls {
    gap: 6px;
  }
  .profile-editor .controls .btn:not(.clear-photo) {
    padding-inline: 9px;
  }
  .background-sample {
    aspect-ratio: 2.4;
  }
}
@media (max-width: 375px) {
  .profile-editor {
    --portrait: 48px;
  }
  .profile-editor .controls .profile-avatar {
    margin-right: 0;
  }
  .profile-editor .controls .btn:not(.clear-photo) {
    font-size: 13px;
    padding-inline: 7px;
  }
  .profile-editor .controls:has(.clear-photo) .btn:not(.clear-photo) svg {
    display: none;
  }
}
@media (max-width: 640px) and (max-height: 700px) {
  .profile-editor .stack {
    gap: 11px;
  }
  .profile-editor .background-sample {
    aspect-ratio: 3.6;
  }
  .profile-editor legend {
    margin-bottom: 5px;
  }
  .modal:has(.profile-editor) > header {
    margin-bottom: 6px;
  }
  .profile-editor .profile-actions {
    padding-top: 9px;
  }
}
@media (max-height: 500px) {
  .profile-editor .profile-actions {
    position: static;
  }
}
</style>
