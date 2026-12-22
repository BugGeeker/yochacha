<script setup lang="ts">
import { defineAsyncComponent, watch } from "vue";
import { distributionNotice } from "./features/media/distribution";
import { progress } from "./features/backup/progress";
import { Meter, Button, EyeOff, LockKeyhole, Mark } from "@yochacha/ui";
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
  <main v-if="restoring" class="center stack">
    <Mark />
    <h1>{{ $t("画廊维护中") }}</h1>
    <p v-if="status?.resetFailed" role="alert">
      {{ $t("清盘未完成，请检查存储权限后重启服务继续清理") }}
    </p>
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
    <p role="alert">{{ $t(failure || "请检查画廊服务是否在线。") }}</p>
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
  <div
    class="media-notice row glass-menu"
    v-if="
      distributionNotice &&
      !masked &&
      !restoring &&
      status?.user?.step === 'ready'
    "
    role="status"
  >
    <span>{{ $t(distributionNotice) }}</span><Button
      variant="ghost"
      @click="distributionNotice = ''"
      >{{ $t("知道了") }}</Button
    >
  </div>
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

<style scoped>
.media-notice {
  position: fixed;
  bottom: max(1rem, env(safe-area-inset-bottom));
  left: 50%;
  transform: translateX(-50%);
  z-index: 100;
  padding: 0.5rem 1rem;
  width: max-content;
  max-width: 94vw;
}
</style>
