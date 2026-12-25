<script setup lang="ts">
import { defineAsyncComponent, watch } from "vue";
import { distributionNotice } from "./features/media/distribution";
import { progress } from "./features/backup/progress";
import { Notice, Meter, Button, EyeOff, LockKeyhole, Mark } from "@yochacha/ui";
import { RouterView } from "vue-router";
import { provideImageVisibility } from "./shared/imageVisibility";
import { useSession } from "./app/session/useSession";
import "./style.css";
const LogoutDialog = defineAsyncComponent(
  () => import("./app/session/LogoutDialog.vue"),
);
const Access = defineAsyncComponent(
  () => import("./features/account/Access.vue"),
);
const {
  connected,
  retry,
  status,
  renamed,
  masked,
  checking,
  reconnecting,
  leaving,
  failure,
  pulse,
  restoring,
  task,
  refresh,
  end,
  hide,
  confirmLogout,
  resume,
  requestLeave,
  leave,
} = useSession();
provideImageVisibility(status);
// Keep the page and its scroll position mounted during a brief check. Cover
// teleported dialogs too, and only reveal the DOM after Vue applies the result.
watch(
  () =>
    checking.value &&
    !masked.value &&
    !failure.value &&
    connected.value &&
    !restoring.value,
  (pending) =>
    document.documentElement.classList.toggle("checking-session", !!pending),
  { flush: "post" },
);
</script>
<template>
  <div id="app-notices" class="toast-stack">
    <Notice
      v-if="
        distributionNotice &&
        !masked &&
        !restoring &&
        status?.user?.step === 'ready'
      "
      class="media-notice"
      tone="warning"
    >
      {{ $t(distributionNotice) }}
      <template #action
        ><Button @click="distributionNotice = ''">{{
          $t("知道了")
        }}</Button></template
      >
    </Notice>
  </div>
  <main v-if="restoring" class="center stack">
    <Mark />
    <h1>{{ $t("画廊维护中") }}</h1>
    <Notice v-if="status?.resetFailed" tone="error">
      {{ $t("清盘未完成，请检查存储权限后重启服务继续清理") }}
    </Notice>
    <p v-else>{{ $t("维护完成后会自动返回。") }}</p>
    <Meter
      v-if="task?.total"
      :label="progress(task)"
      :value="Math.floor((100 * task.done) / task.total)"
    />
  </main>
  <main v-else-if="connected === false || failure" class="center stack">
    <Mark />
    <h1>
      {{ connected && status ? $t("请检查操作结果") : $t("连接暂时中断") }}
    </h1>
    <Notice tone="error">{{
      $t(failure || "请检查画廊服务是否在线。")
    }}</Notice>
    <Button
      @click="
        retry();
        refresh();
      "
      >{{ $t("重新连接") }}</Button
    >
  </main>
  <!-- After a disconnect, wait for status before mounting any account data.
       Shared views must also reload their grant on an ordinary return. -->
  <main
    v-else-if="
      !status ||
      leaving ||
      reconnecting ||
      (checking && !masked && $route.name === 'shared')
    "
    class="center"
  >
    <Mark />
  </main>
  <main v-else-if="masked" class="center stack">
    <EyeOff />
    <h1>{{ $t("画廊已隐藏") }}</h1>
    <Button variant="primary" @click="resume()">{{
      $t("继续浏览")
    }}</Button><Button @click="leave(true)"
      ><LockKeyhole />{{ $t("锁定所有设备") }}</Button
    >
  </main>
  <main
    class="center stack"
    v-else-if="
      status.user?.step === 'ready' &&
      $route.name === 'settings' &&
      !status.user.admin
    "
  >
    <h1>{{ $t("无权访问") }}</h1>
    <RouterLink to="/">{{ $t("返回图库") }}</RouterLink>
  </main>
  <RouterView
    v-else-if="status.user?.step === 'ready'"
    :key="
      status.user.id + ($route.name === 'collection-edit' ? $route.path : '')
    "
    :status="status"
    :user="status.user"
    :pulse="pulse"
    @mask="hide"
    @leave="requestLeave"
    @changed="end"
    @refresh="refresh"
  />
  <Access
    v-else
    :status="status"
    :renamed="renamed"
    :refresh="refresh"
    @logout="requestLeave(false)"
  />
  <LogoutDialog
    v-if="confirmLogout"
    v-model:open="confirmLogout"
    @confirm="leave(false)"
  />
</template>

<style>
.checking-session body,
.checking-session body * {
  visibility: hidden !important;
  transition: none !important;
}
</style>
