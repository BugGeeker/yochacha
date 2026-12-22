<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref } from "vue";
import { Button, CheckBoxField, Plus, X } from "@yochacha/ui";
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
const box = ref<HTMLDialogElement>();
const busy = ref(false),
  ready = ref(action.mode !== "choose"),
  error = ref("");
const name = ref(action.mode === "rename" ? (action.folder.name ?? "") : "");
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
onMounted(async () => {
  box.value?.showModal();
  if (action.mode === "choose") {
    try {
      const [, rows] = await Promise.all([
        loadFolders(),
        favoriteStatus({ body: { ids: [action.card.id] } }),
      ]);
      original = new Set(rows.map((r) => r.folder));
      selected.value = new Set(original);
      ready.value = true;
    } catch (e) {
      error.value = message(e);
    }
  }
});
onBeforeUnmount(() => box.value?.close());
function check(id: string, checked: boolean) {
  if (action.mode === "move") selected.value.clear();
  if (checked) selected.value.add(id);
  else selected.value.delete(id);
}
async function create() {
  const { id } = await createFavoriteFolder({
    body: { name: name.value.trim() },
  });
  name.value = "";
  await loadFolders();
  check(id, true);
}
async function submit(onlyCreate = false) {
  if (busy.value || !ready.value) return;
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
  <dialog
    ref="box"
    class="modal favorite-dialog"
    aria-labelledby="favorite-title"
    @cancel.prevent="!busy && (prompt = undefined)"
    @keydown.stop
  >
    <header class="row">
      <h2 id="favorite-title">{{ $t(title) }}</h2>
      <button
        class="icon"
        :aria-label="$t('关闭')"
        :disabled="busy"
        @click="prompt = undefined"
      >
        <X />
      </button>
    </header>
    <form class="stack" @submit.prevent="submit()">
      <template v-if="action.mode === 'delete'">
        <strong>{{ action.folder.name }}</strong>
        <p>{{ $t("只删除此收藏夹，原作品和其他收藏夹不受影响。") }}</p>
      </template>
      <template v-else>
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
        <div class="row">
          <input
            v-model="name"
            :disabled="busy || !ready"
            :placeholder="
              $t(
                action.mode === 'choose' || action.mode === 'move'
                  ? '新建收藏夹'
                  : '收藏夹名称',
              )
            "
            :aria-label="$t('收藏夹名称')"
            maxlength="120"
            :required="action.mode === 'rename' || action.mode === 'create'"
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
      </template>
      <p v-if="error" class="error" role="alert">{{ $t(error) }}</p>
      <footer class="inline">
        <Button
          type="button"
          variant="ghost"
          :disabled="busy"
          @click="prompt = undefined"
          >{{ $t("取消") }}</Button
        >
        <Button
          type="submit"
          variant="primary"
          :disabled="
            busy ||
            !ready ||
            (action.mode === 'move' && !selected.size && !name.trim())
          "
          >{{
            $t(
              action.mode === "delete"
                ? "删除收藏夹"
                : action.mode === "move"
                  ? "移动"
                  : "保存",
            )
          }}</Button
        >
      </footer>
    </form>
  </dialog>
</template>
<style scoped>
.favorite-dialog {
  color: var(--fg);
  margin: auto;
  width: min(440px, calc(100% - 24px));
}
.favorite-dialog::backdrop {
  background: #070813af;
}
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
input {
  flex: 1;
  min-width: 0;
}
footer {
  justify-content: flex-end;
  margin-top: 8px;
}
@media (max-width: 600px) {
  .favorite-dialog {
    margin: auto auto 0;
    width: 100%;
    max-width: 100%;
    border-radius: 22px 22px 0 0;
    padding: 20px 18px calc(20px + env(safe-area-inset-bottom));
  }
}
</style>
