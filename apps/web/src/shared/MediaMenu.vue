<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { Card } from "@yochacha/api-client";
import {
  ActionMenu,
  type ActionItem,
  Heart,
  Bookmark,
  PencilLine,
  Share2,
  Info,
  FolderMinus,
  Trash2,
} from "@yochacha/ui";
import { translate } from "../locale";
import { useFavorites } from "./favorites";

const props = defineProps<{
  card: Card;
  editable?: boolean;
  deletable?: boolean;
}>();
const emit = defineEmits<{ edit: [share: boolean]; delete: [] }>();
const {
  user,
  active,
  folder,
  observe,
  members,
  saving,
  like,
  removeFromFolder,
  prompt,
} = useFavorites();
const open = ref(false);
watch(
  () => (open.value && props.card.kind !== "pdf" ? props.card.id : undefined),
  (id, _, cleanup) => {
    if (id) cleanup(observe(id));
  },
);

const items = computed(() => {
  const actions: ActionItem[] = [];
  const { kind, grant } = props.card;
  if (kind !== "pdf") {
    const membership = members.get(props.card.id);
    const busy = saving.has(props.card.id);
    const liked = membership?.includes(user);
    const saved = membership?.some((id) => id !== user);
    actions.push(
      {
        value: liked ? "unlike" : "like",
        label: translate(liked ? "取消喜欢" : "喜欢"),
        icon: Heart,
        selected: liked,
        disabled: busy || !membership,
      },
      {
        value: "save",
        label: translate(saved ? "管理收藏" : "加入收藏夹"),
        icon: Bookmark,
        selected: saved,
        disabled: busy,
      },
    );
    if (active.value && folder.value && folder.value !== user)
      actions.push({
        value: "remove",
        label: translate("从此收藏夹移除"),
        icon: FolderMinus,
        divider: true,
        disabled: busy,
      });
  }
  if (props.editable && !grant) {
    const album = kind === "collection";
    actions.push({
      value: "edit",
      label: translate(album ? "编辑作品集" : "作品详情"),
      icon: album ? PencilLine : Info,
      divider: actions.length > 0,
    });
    if (album)
      actions.push({
        value: "share",
        label: translate("共享作品集"),
        icon: Share2,
      });
    else if (props.deletable)
      actions.push({
        value: "delete",
        label: translate("删除作品"),
        icon: Trash2,
        danger: true,
        divider: true,
      });
  }
  return actions;
});

function choose(value: string) {
  const card = props.card;
  switch (value) {
    case "like":
      return void like(card);
    case "unlike":
      return void removeFromFolder(card, user);
    case "save":
      prompt.value = { mode: "choose", card };
      break;
    case "remove":
      return void removeFromFolder(card, folder.value);
    case "edit":
    case "share":
      emit("edit", value === "share");
      break;
    case "delete":
      emit("delete");
      break;
  }
}
</script>
<template>
  <ActionMenu
    v-if="items.length"
    :items="items"
    @open-change="open = $event"
    @select="choose"
  />
</template>
