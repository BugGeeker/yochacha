<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import {
  setFnosPermission,
  createUser,
  deleteMember,
  listUsers,
  renameMember,
  renameUser,
  type Member,
} from "@yochacha/api-client";
import {
  Button,
  HardDrive,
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
const revoke = ref<Member>();
function toggleFnos(user: Member) {
  if (user.fnosImport) {
    error.value = "";
    revoke.value = user;
  } else setAccess(user, true);
}
function setAccess(user: Member, enabled: boolean) {
  void run(async () => {
    await setFnosPermission({
      id: user.id,
      body: { enabled, username: user.username },
    });
    user.fnosImport = enabled;
    revoke.value = undefined;
  });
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
    <p v-if="error && !action && !revoke" class="error" role="alert">
      {{ $t(error) }}
    </p>
    <div
      class="access-note"
      v-if="users.some((u) => u.fnosImport !== undefined)"
    >
      <HardDrive aria-hidden="true" /><small>{{
        $t("允许从 fnOS 导入的成员可访问私匣当前及以后获授权的全部目录。")
      }}</small>
    </div>
    <Modal
      v-if="revoke"
      :open="true"
      :title="$t('关闭 fnOS 导入权限')"
      @update:open="!busy && (revoke = undefined)"
    >
      <div class="stack">
        <strong>{{ revoke.username }}</strong>
        <p>
          {{
            $t(
              "关闭后将终止并清理该成员未提交的 fnOS 导入。已提交的作品和源文件不受影响。",
            )
          }}
        </p>
        <p v-if="error" class="error" role="alert">{{ $t(error) }}</p>
        <div class="row">
          <Button
            variant="ghost"
            :disabled="busy"
            @click="revoke = undefined"
            >{{ $t("取消") }}</Button
          >
          <Button
            variant="danger"
            :loading="busy"
            @click="setAccess(revoke, false)"
            >{{ $t("确认关闭") }}</Button
          >
        </div>
      </div>
    </Modal>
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
        <label
          v-if="!user.admin && user.fnosImport !== undefined"
          class="fnos-permission"
        >
          <input
            type="checkbox"
            :checked="user.fnosImport"
            :disabled="busy"
            :aria-label="$t('允许从 fnOS 导入') + ' ' + user.username"
            @click.prevent="toggleFnos(user)"
          />
          <span>{{ $t("允许从 fnOS 导入") }}</span>
        </label>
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
.access-note {
  display: flex;
  align-items: start;
  gap: 8px;
}
.access-note svg {
  margin-top: 2px;
  color: var(--accent);
  flex: none;
}
.fnos-permission {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 13px;
  min-height: 44px;
  cursor: pointer;
  margin-right: 12px;
}
.fnos-permission input {
  appearance: none;
  flex: none;
  position: relative;
  background: var(--line);
  width: 34px;
  height: 20px;
  margin: 0;
  border: 1px solid color-mix(in srgb, var(--muted) 50%, transparent);
  border-radius: 16px;
  cursor: pointer;
}
.fnos-permission input::before {
  content: "";
  position: absolute;
  top: 2px;
  left: 2px;
  background: var(--fg);
  width: 14px;
  height: 14px;
  border-radius: 50%;
  transition: transform 0.15s;
}
.fnos-permission input:checked {
  background: var(--button);
  border-color: var(--accent);
}
.fnos-permission input:checked::before {
  transform: translateX(14px);
}
.fnos-permission:has(:checked) {
  color: var(--accent);
}
@media (max-width: 600px) {
  article:has(.fnos-permission) {
    flex-wrap: wrap;
  }
  .fnos-permission {
    order: 1;
    flex-basis: 100%;
    margin: 0 7px 0 44px;
    justify-content: space-between;
    flex-direction: row-reverse;
  }
}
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
  border-radius: var(--radius-card);
  background: var(--surface-card);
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
