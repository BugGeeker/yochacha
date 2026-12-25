<script setup lang="ts">
import { ref, onMounted } from "vue";
import { Notice, ConfirmDialog, Button, TextField, Share2 } from "@yochacha/ui";
import {
  listShares,
  shareCollection,
  unshare,
  type Share,
  type Card,
} from "@yochacha/api-client";
import { useAction } from "../../shared/useAction";
const { c } = defineProps<{ c: Card }>();
const { run, error, busy, submit, submitting } = useAction();
defineExpose({ submitting });
const username = ref(""),
  shares = ref<Share[]>([]);
async function load() {
  shares.value = (await listShares({ id: c.id })).items;
}
onMounted(() => run(load));
const revoke = ref<{ id: string; title: string; grant: Share }>();
function change() {
  void submit(async () => {
    const target = revoke.value;
    if (target) {
      await unshare({ id: target.id, grant: target.grant.id });
      revoke.value = undefined;
      shares.value = shares.value.filter((s) => s.id !== target.grant.id);
    } else {
      await shareCollection({
        id: c.id,
        body: { username: username.value.trim() },
      });
      username.value = "";
    }
    await load();
  });
}
</script>
<template>
  <Notice v-if="error && !revoke" tone="error">{{ $t(error) }}</Notice>
  <h3>{{ c?.title }}</h3>
  <p>
    {{
      $t(
        "接收者可独立浏览，包括以后加入的内容。移出作品或撤销共享会终止后续读取。",
      )
    }}
  </p>
  <form class="stack" @submit.prevent="change()">
    <TextField
      v-model="username"
      :disabled="submitting"
      :label="$t('实例内用户名')"
      required
    />
    <Button
      type="submit"
      variant="primary"
      :loading="submitting && !revoke"
      :disabled="busy"
      ><Share2 v-if="!submitting" />{{ $t("添加只读共享") }}</Button
    >
  </form>
  <div class="row" v-for="s in shares" :key="s.id">
    {{ s.username
    }}<Button
      :disabled="busy"
      variant="danger"
      @click="
        error = '';
        revoke = { id: c.id, title: c.title, grant: s };
      "
      >{{ $t("撤销共享") }}</Button
    >
  </div>
  <ConfirmDialog
    v-if="revoke"
    :title="$t('撤销共享')"
    :subject="revoke.title"
    :icon="Share2"
    :confirm-label="$t('撤销共享')"
    :busy="busy"
    :error="error && $t(error)"
    @cancel="
      revoke = undefined;
      error = '';
    "
    @confirm="change"
  >
    <p>
      {{
        $t("撤销后，{name} 将无法再通过此共享访问作品集。原作品会保留。", {
          name: revoke.grant.username,
        })
      }}
    </p>
  </ConfirmDialog>
</template>
