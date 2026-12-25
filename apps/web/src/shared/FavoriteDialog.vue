<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import {
  Notice,
  ConfirmDialog,
  Folder,
  Button,
  CheckBoxField,
  Modal,
  Plus,
  TextField,
} from "@yochacha/ui";
import {
  createFavoriteFolder,
  deleteFavoriteFolder,
  favoriteStatus,
  moveFavorites,
  renameFavoriteFolder,
} from "@yochacha/api-client";
import { useFavorites } from "./favorites";
import { message } from "./format";
const { prompt, folders, notify, loadFolders, change, changed, picked } =
  useFavorites();
const action = prompt.value!;
// The viewer is in the browser's top layer. A body portal would be inert behind it.
const portalTarget =
  document.querySelector<HTMLElement>("dialog.viewer[open]") ?? undefined;
const busy = ref(false),
  ready = ref(action.mode !== "choose"),
  error = ref("");
const name = ref(action.mode === "rename" ? (action.folder.name ?? "") : "");
const requiresName = action.mode === "rename" || action.mode === "create";
const selected = ref(new Set<string>());
let original = new Set<string>();
const options = computed(() =>
  folders.value.filter(
    (f) => f.name && (action.mode !== "move" || f.id !== action.source),
  ),
);
const title = {
  create: "新建收藏夹",
  choose: "收藏到收藏夹",
  move: "移动到收藏夹",
  rename: "重命名收藏夹",
  delete: "删除收藏夹",
}[action.mode];
async function loadChoices() {
  error.value = "";
  if (action.mode === "choose") {
    try {
      const [, rows] = await Promise.all([
        loadFolders(true),
        favoriteStatus({ body: { ids: [action.card.id] } }),
      ]);
      original = new Set(rows.map((r) => r.folder));
      selected.value = new Set(original);
      ready.value = true;
    } catch (e) {
      error.value = message(e);
    }
  }
}
onMounted(loadChoices);
function check(id: string, checked: boolean) {
  if (action.mode === "move") selected.value.clear();
  if (checked) selected.value.add(id);
  else selected.value.delete(id);
}
async function create() {
  const title = name.value.trim();
  const { id } = await createFavoriteFolder({
    body: { name: title },
  });
  name.value = "";
  if (!folders.value.some((f) => f.id === id))
    folders.value = [
      ...folders.value,
      { id, name: title, count: 0, preview: null },
    ];
  check(id, true);
}
async function submit(onlyCreate = false) {
  if (busy.value || !ready.value || (requiresName && !name.value.trim()))
    return;
  busy.value = true;
  error.value = "";
  try {
    if (onlyCreate) {
      await create();
      return;
    }
    switch (action.mode) {
      case "create":
        await create();
        break;
      case "rename":
        await renameFavoriteFolder({
          id: action.folder.id,
          body: { name: name.value.trim() },
        });
        break;
      case "delete":
        await deleteFavoriteFolder({ id: action.folder.id });
        break;
      case "choose": {
        if (name.value.trim()) await create();
        const add = [...selected.value].filter((id) => !original.has(id));
        const remove = [...original].filter((id) => !selected.value.has(id));
        if (add.length || remove.length) await change(action.card, add, remove);
        break;
      }
      case "move": {
        if (name.value.trim()) await create();
        const destination = [...selected.value][0];
        if (!destination) return;
        await moveFavorites({
          body: { source: action.source, destination, ids: action.ids },
        });
        picked.value = undefined;
        break;
      }
    }
    notify(
      action.mode === "delete"
        ? "已删除收藏夹"
        : action.mode === "move"
          ? "已移动收藏项"
          : "已保存",
    );
    prompt.value = undefined;
    changed();
  } catch (e) {
    error.value = message(e);
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <ConfirmDialog
    v-if="action.mode === 'delete'"
    class="favorite-dialog"
    :title="$t(title)"
    :icon="Folder"
    :subject="action.folder.name ?? undefined"
    :detail="$t('{count} 项', { count: action.folder.count })"
    :confirm-label="$t('删除收藏夹')"
    trash
    :busy="busy"
    :error="error && $t(error)"
    :portal-target="portalTarget"
    @keydown.left.stop
    @keydown.right.stop
    @cancel="prompt = undefined"
    @confirm="submit()"
  >
    <p>{{ $t("只删除此收藏夹，原作品和其他收藏夹不受影响。") }}</p>
  </ConfirmDialog>
  <Modal
    v-else
    class="favorite-dialog"
    :title="$t(title)"
    :open="true"
    :busy="busy"
    :portal-target="portalTarget"
    @update:open="!$event && !busy && (prompt = undefined)"
    @keydown.left.stop
    @keydown.right.stop
  >
    <form class="stack" novalidate @submit.prevent="submit()">
      <template v-if="action.mode === 'choose' || action.mode === 'move'">
        <p v-if="action.mode === 'choose'" class="truncate">
          {{ action.card.title }}
        </p>
        <p v-else>
          {{ $t("已选 {count} 项", { count: action.ids.length }) }}
        </p>
        <div class="choices" v-if="ready && options.length">
          <CheckBoxField
            v-for="d in options"
            :key="d.id"
            :model-value="selected.has(d.id)"
            :disabled="busy"
            @update:model-value="check(d.id, $event)"
            >{{ d.name }} <small>{{ d.count }}</small></CheckBoxField
          >
        </div>
      </template>
      <div class="folder-name">
        <TextField
          v-model="name"
          :label="$t('收藏夹名称')"
          :disabled="busy || !ready"
          :placeholder="requiresName ? undefined : $t('新建收藏夹')"
          maxlength="120"
          :required="requiresName"
        />
        <Button
          v-if="action.mode === 'choose' || action.mode === 'move'"
          type="button"
          :disabled="busy || !name.trim()"
          :aria-label="$t('新建收藏夹')"
          @click="submit(true)"
          ><Plus
        /></Button>
      </div>
      <Notice v-if="error" tone="error"
        >{{ $t(error) }}
        <template #action v-if="!ready"
          ><Button @click="loadChoices">{{ $t("重试") }}</Button></template
        >
      </Notice>
      <p v-else-if="!ready" role="status">{{ $t("正在载入…") }}</p>
      <footer class="modal-actions">
        <Button type="button" :disabled="busy" @click="prompt = undefined">{{
          $t("取消")
        }}</Button>
        <Button
          type="submit"
          :loading="busy"
          variant="primary"
          :disabled="
            busy ||
            !ready ||
            (requiresName && !name.trim()) ||
            (action.mode === 'move' && !selected.size && !name.trim())
          "
          >{{ $t(action.mode === "move" ? "移动" : "保存") }}</Button
        >
      </footer>
    </form>
  </Modal>
</template>
<style scoped>
.choices {
  display: grid;
  gap: 2px;
  max-height: 40dvh;
  overflow: auto;
}
.choices button {
  min-height: 44px;
  overflow-wrap: anywhere;
  border-bottom: 1px solid var(--line);
}
small {
  margin-left: 6px;
  color: var(--muted);
}
.folder-name {
  display: flex;
  gap: 8px;
  align-items: flex-end;
}
.folder-name :deep(.field) {
  flex: 1;
  min-width: 0;
}
@media (max-width: 600px) {
  :global(.positioner:has(> .favorite-dialog[role="dialog"])) {
    padding: 0;
    align-items: end;
  }
  :global(.modal.favorite-dialog[role="dialog"]) {
    width: 100%;
    border-radius: 22px 22px 0 0;
    padding: 20px 18px calc(20px + env(safe-area-inset-bottom));
  }
}
</style>
