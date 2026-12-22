<script setup lang="ts">
import { computed } from "vue";
import { deleteAsset, type Card } from "@yochacha/api-client";
import { Button, Modal } from "@yochacha/ui";
import { useAction } from "../../shared/useAction";
const props = defineProps<{ card: Card }>();
const emit = defineEmits<{ close: []; deleted: [] }>();
const { busy, error, run } = useAction();
const collections = computed(
  () => props.card.collectionTitles?.join("、") ?? "",
);
function close() {
  if (!busy.value) emit("close");
}
function confirm() {
  void run(async () => {
    await deleteAsset({ id: props.card.id });
    emit("deleted");
  });
}
</script>
<template>
  <Modal :open="true" :title="$t('删除媒体')" @update:open="close">
    <div class="stack">
      <p v-if="error" class="error" role="alert">{{ $t(error) }}</p>
      <p v-if="collections">
        {{
          $t(
            "将从作品集「{name}」中移出该媒体，并从图库中永久删除。此操作无法撤销",
            { name: collections },
          )
        }}
      </p>
      <p v-else>
        {{ $t("将从图库中永久删除该媒体。此操作无法撤销") }}
      </p>
      <footer class="row">
        <Button :disabled="busy" @click="close">{{ $t("取消") }}</Button>
        <Button variant="danger" :loading="busy" @click="confirm">{{
          $t("确认移出并删除媒体")
        }}</Button>
      </footer>
    </div>
  </Modal>
</template>
