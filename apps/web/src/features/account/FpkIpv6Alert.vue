<script setup lang="ts">
import type { Status } from "@yochacha/api-client";

defineProps<{ status: Status }>();
</script>

<template>
  <div
    v-if="status.user?.admin && status.fpkIpv6Requested === false"
    class="ipv6-alert"
    role="alert"
  >
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 5 4 19h16Z M12 10v4m0 2v.2" />
    </svg>
    <div>
      <strong>{{ $t("未开启 IPv6 监听，无法通过 IPv6 直连私匣") }}</strong>
      <div>
        {{
          $t(
            "请前往飞牛应用中心 → Yochacha 私匣 → 应用设置，勾选「监听 IPv6 网络」并保存。",
          )
        }}
      </div>
    </div>
  </div>
</template>

<style scoped>
.ipv6-alert {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 14px 16px;
  border: 1px solid #b94952;
  border-left: 4px solid #ff626c;
  border-radius: var(--radius-card);
  background: #391d23;
  color: #ffc7ca;
  line-height: 1.6;
}
strong {
  display: block;
  margin-bottom: 3px;
  font-size: 16px;
  color: #fff1f2;
}
svg {
  flex: none;
  width: 34px;
  height: 34px;
  padding: 3px;
  background: #d83343;
  border-radius: 50%;
  fill: none;
  stroke: white;
  stroke-width: 1.8;
  stroke-linejoin: round;
  stroke-linecap: round;
}
</style>
