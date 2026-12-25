<script setup lang="ts">
import { locale } from "../../locale";
import { Notice, CheckBoxField, TextField } from "@yochacha/ui";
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
      {{
        $t("账号 {users} · 作品集 {collections} · 媒体 {assets}", {
          users: plan.manifest.users,
          collections: plan.manifest.collections,
          assets: plan.manifest.assets,
        })
      }}
      · {{ bytes(plan.manifest.db + plan.manifest.media) }}
    </p>
    <Notice v-if="plan.shortfall" tone="error">
      {{ $t("还需要 {size} 可用空间", { size: bytes(plan.shortfall) }) }}
    </Notice>
    <Notice tone="warning"
      >{{ $t("恢复期间画廊暂停服务。账号密码和共享权限将回到快照时的状态。")
      }}{{
        setup ? "" : $t(" 现有数据保留在旧库，后续变更不会自动合并。")
      }}</Notice
    >
    <TextField :label="$t('快照中的管理员用户名')" v-model="admin" required />
    <TextField
      :label="$t('快照中的管理员密码')"
      v-model="adminPassword"
      type="password"
      autocomplete="off"
      required
    />
    <CheckBoxField
      v-model="confirm"
      class="choice"
      :label="$t('已核对快照，确认开始全库恢复')"
    />
  </div>
</template>
