<script setup lang="ts">
import { Notice } from "@yochacha/ui";
import type { Status } from "@yochacha/api-client";

defineProps<{ status: Status }>();
</script>

<template>
  <Notice
    v-if="status.user?.admin && status.fpkIpv6Requested === false"
    class="ipv6-alert"
    tone="warning"
    role="alert"
    :title="$t('未开启 IPv6 监听，无法通过 IPv6 直连私匣')"
  >
    {{
      $t(
        "请前往飞牛应用中心 → Yochacha 私匣 → 应用设置，勾选「监听 IPv6 网络」并保存。",
      )
    }}
  </Notice>
</template>
