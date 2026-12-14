<script setup lang="ts">
import { ref, onMounted } from "vue";
import { Button, TextField, Share2 } from "@yochacha/ui";
import {
  listShares,
  shareCollection,
  unshare,
  type Share,
  type Card,
} from "@yochacha/api-client";
import { useAction } from "../../shared/useAction";
const { c } = defineProps<{ c: Card }>();
const { run, error, busy } = useAction();
const username = ref(""),
  shares = ref<Share[]>([]);
async function load() {
  shares.value = (await listShares({ id: c.id })).items;
}
onMounted(() => run(load));
function change(grant?: string) {
  void run(async () => {
    if (grant) await unshare({ id: c.id, grant });
    else
      await shareCollection({
        id: c.id,
        body: { username: username.value.trim() },
      });
    username.value = "";
    await load();
  });
}
</script>
<template>
  <p v-if="error" class="error" role="alert">{{ $t(error) }}</p>
  <h3>{{ c?.title }}</h3>
  <p>
    {{
      $t(
        "接收者可独立浏览，包括以后加入的内容。移出作品或撤销共享会终止后续读取。",
      )
    }}
  </p>
  <form class="stack" @submit.prevent="change()">
    <TextField v-model="username" :label="$t('实例内用户名')" required />
    <Button type="submit" variant="primary" :disabled="busy"
      ><Share2 />{{ $t("添加只读共享") }}</Button
    >
  </form>
  <div class="row" v-for="s in shares" :key="s.id">
    {{ s.username
    }}<Button :disabled="busy" variant="danger" @click="change(s.id)">{{
      $t("撤销共享")
    }}</Button>
  </div>
</template>
