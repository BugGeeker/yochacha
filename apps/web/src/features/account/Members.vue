<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import {
  createUser,
  deleteMember,
  listUsers,
  renameMember,
  renameUser,
  type Member,
} from "@yochacha/api-client";
import {
  Button,
  Modal,
  TextField,
  PencilLine,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  UserRound,
} from "@yochacha/ui";
import PasswordHint from "./PasswordHint.vue";
import { useAction } from "../../shared/useAction";
const { busy, error, run } = useAction();
const users = ref<Member[]>([]),
  query = ref(""),
  page = ref(0);
const size = 10;
const filtered = computed(() => {
  const q = query.value.trim().toLowerCase();
  return users.value.filter((u) => u.username.toLowerCase().includes(q));
});
const visible = computed(() =>
  filtered.value.slice(page.value * size, (page.value + 1) * size),
);
watch(query, () => (page.value = 0));
watch(filtered, (rows) => {
  page.value = Math.max(
    0,
    Math.min(page.value, Math.ceil(rows.length / size) - 1),
  );
});
async function load() {
  users.value = (await listUsers()).items;
}
onMounted(() => run(load));
const action = ref<"创建账号" | "修改用户名" | "删除成员">(),
  target = ref<Member>();
const name = ref(""),
  password = ref("");
function edit(mode: typeof action.value, user?: Member) {
  if (busy.value) return;
  error.value = "";
  action.value = mode;
  target.value = user;
  name.value = user?.username ?? "";
  password.value = "";
}
function save() {
  void run(async () => {
    const user = target.value;
    if (!user) {
      await createUser({
        body: { username: name.value, password: password.value },
      });
    } else {
      const body = { username: user.username, currentPassword: password.value };
      if (action.value === "删除成员") {
        await deleteMember({ id: user.id, body });
      } else if (user.admin) {
        await renameUser({ body: { ...body, username: name.value } });
        password.value = "";
        window.dispatchEvent(new Event("username-changed"));
        return;
      } else
        await renameMember({
          id: user.id,
          body: { ...body, newUsername: name.value },
        });
    }
    password.value = "";
    action.value = undefined;
    target.value = undefined;
    query.value = "";
    await load();
    const index = users.value.findIndex((u) => u.username === name.value);
    if (index >= 0) page.value = Math.floor(index / size);
  });
}
</script>
<template>
  <section class="stack members">
    <div class="member-tools">
      <label class="search-member"
        ><Search /><input
          v-model="query"
          type="search"
          :aria-label="$t('搜索成员')"
          :placeholder="$t('搜索成员')"
      /></label>
      <button
        class="icon"
        :aria-label="$t('刷新')"
        :disabled="busy"
        @click="run(load)"
      >
        <RefreshCw />
      </button>
      <Button variant="primary" :disabled="busy" @click="edit('创建账号')"
        ><Plus />{{ $t("创建账号") }}</Button
      >
    </div>
    <p v-if="error && !action" class="error" role="alert">{{ $t(error) }}</p>
    <div class="list">
      <article v-for="user in visible" :key="user.id">
        <span class="avatar" :class="{ admin: user.admin }"
          ><ShieldCheck v-if="user.admin" /><UserRound v-else
        /></span>
        <div class="details">
          <b :title="user.username">{{ user.username }}</b><small>{{
            $t(user.admin ? "管理员" : user.pending ? "等待首次登录" : "成员")
          }}</small>
        </div>
        <button
          class="icon"
          :aria-label="$t('修改用户名') + ' ' + user.username"
          :title="$t('修改用户名')"
          :disabled="busy"
          @click="edit('修改用户名', user)"
        >
          <PencilLine />
        </button>
        <button
          v-if="!user.admin"
          class="icon remove"
          :aria-label="$t('删除成员') + ' ' + user.username"
          :title="$t('删除成员')"
          :disabled="busy"
          @click="edit('删除成员', user)"
        >
          <Trash2 />
        </button>
      </article>
      <p v-if="!visible.length && !error" class="empty-row">
        {{ $t(busy ? "加载中…" : "没有匹配的成员") }}
      </p>
    </div>
    <div class="row">
      <small>{{ $t("成员") }} · {{ filtered.length }}</small>
      <div class="inline" v-if="filtered.length > size">
        <Button :disabled="!page" @click="page--">{{ $t("上一页") }}</Button>
        <small>{{ page + 1 }} / {{ Math.ceil(filtered.length / size) }}</small>
        <Button
          :disabled="(page + 1) * size >= filtered.length"
          @click="page++"
          >{{ $t("下一页") }}</Button
        >
      </div>
    </div>
    <Modal
      v-if="action"
      :open="true"
      :title="$t(action)"
      @update:open="edit(undefined)"
    >
      <form class="stack member-form" @submit.prevent="save">
        <strong v-if="target">{{ target.username }}</strong>
        <small v-if="action === '删除成员'">{{
          $t(
            "删除后无法撤销。该成员将退出所有设备，收到的共享和空创作者目录也会移除。",
          )
        }}</small>
        <small v-else-if="target">{{
          $t("更改生效后，所有设备需要重新登录，未完成的转码任务需要重新授权。")
        }}</small>
        <TextField
          v-if="action !== '删除成员'"
          :label="$t('新用户名')"
          v-model="name"
          required
          autocomplete="off"
          :disabled="busy"
        />
        <TextField
          :label="$t(target ? '当前管理员密码' : '初始密码')"
          type="password"
          :autocomplete="target ? 'current-password' : 'new-password'"
          v-model="password"
          required
          :disabled="busy"
        />
        <PasswordHint v-if="!target" :password="password" />
        <p v-if="error" class="error" role="alert">{{ $t(error) }}</p>
        <div class="row">
          <Button variant="ghost" :disabled="busy" @click="edit(undefined)">{{
            $t("取消")
          }}</Button>
          <Button
            type="submit"
            :variant="action === '删除成员' ? 'danger' : 'primary'"
            :loading="busy"
            :disabled="action === '修改用户名' && name === target?.username"
            >{{
              $t(
                action === "修改用户名"
                  ? target?.admin
                    ? "更新并重新登录"
                    : "保存"
                  : action,
              )
            }}</Button
          >
        </div>
      </form>
    </Modal>
  </section>
</template>
<style scoped>
.member-tools,
article,
.search-member,
.details {
  display: flex;
  align-items: center;
  min-width: 0;
}
.member-tools {
  gap: 6px;
}
.search-member {
  position: relative;
  flex: 1;
}
.search-member svg {
  position: absolute;
  left: 12px;
  color: var(--muted);
  pointer-events: none;
}
.search-member input {
  padding-left: 36px;
  height: 40px;
  min-width: 0;
  width: 100%;
}
.list {
  border: 1px solid var(--line);
  border-radius: 14px;
  overflow: hidden;
}
article {
  padding: 12px 14px;
  gap: 6px;
}
article + article {
  border-top: 1px solid var(--line);
}
.avatar {
  display: grid;
  place-items: center;
  border-radius: 50%;
  background: #ffffff0c;
  color: var(--muted);
  width: 36px;
  height: 36px;
  flex: none;
  margin-right: 6px;
}
.admin {
  color: var(--accent);
  background: #9994ff1a;
}
.details {
  align-items: flex-start;
  flex: 1;
  flex-direction: column;
  gap: 3px;
}
.details b {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  max-width: 100%;
}
.details b,
.member-form strong {
  overflow-wrap: anywhere;
}
.icon {
  width: 40px;
  height: 40px;
  flex: none;
}
.remove:hover {
  color: #ff9898;
}
.empty-row {
  text-align: center;
  padding: 30px 10px;
  color: var(--muted);
}
@media (max-width: 540px) {
  article {
    padding: 10px 6px 10px 10px;
    gap: 2px;
  }
  .member-tools {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto auto;
    gap: 2px;
  }
  .member-tools :deep(.btn) {
    min-height: 42px;
    padding-inline: 10px;
  }
  .search-member input {
    font-size: 16px;
  }
  .icon {
    width: 44px;
    height: 44px;
  }
}
</style>
