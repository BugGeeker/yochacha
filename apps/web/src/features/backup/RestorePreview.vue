<script setup lang="ts">
import { locale } from "../../locale";
import { TextField } from "@yochacha/ui";
import { bytes } from "../../shared/format";
import type { Preview } from "@yochacha/api-client";
defineProps<{ plan: Preview; setup?: boolean }>();
const admin = defineModel<string>("admin", { required: true });
const adminPassword = defineModel<string>("adminPassword", { required: true });
const confirm = defineModel<boolean>("confirm", { required: true });
const date = (time: number) =>
  new Date(time * 1000).toLocaleString(locale.value);
</script>
<template>
  <div class="stack restore-check">
    <h3>{{ $t("核对快照 ·") }} {{ date(plan.manifest.created) }}</h3>
    <p>
      {{ plan.manifest.users }} {{ $t("个账号 ·") }}
      {{ plan.manifest.collections }} {{ $t("个作品集 ·") }}
      {{ plan.manifest.assets }} {{ $t("件媒体 ·") }}
      {{ bytes(plan.manifest.db + plan.manifest.media) }}
    </p>
    <p v-if="plan.shortfall" class="error">
      {{ $t("还需要") }} {{ bytes(plan.shortfall) }} {{ $t("可用空间") }}
    </p>
    <small
      >{{ $t("恢复期间画廊暂停服务。账号密码和共享权限将回到快照时的状态。")
      }}{{
        setup ? "" : $t("现有数据保留在旧库，后续变更不会自动合并。")
      }}</small
    >
    <TextField :label="$t('快照中的管理员用户名')" v-model="admin" required />
    <TextField
      :label="$t('快照中的管理员密码')"
      v-model="adminPassword"
      type="password"
      autocomplete="off"
      required
    />
    <label class="choice"
      ><input type="checkbox" required v-model="confirm" />{{
        $t("已核对快照，确认开始全库恢复")
      }}</label
    >
  </div>
</template>
