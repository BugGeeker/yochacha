<script setup lang="ts">
import ReadingImage from "../media/ReadingImage.vue";
import { listImageUrl } from "../media/listImages";
import { ApiError } from "@yochacha/api-client";
import { computed, ref } from "vue";
import { deleteAsset, type Card } from "@yochacha/api-client";
import { ConfirmDialog, FileIcon } from "@yochacha/ui";
import { useAction } from "../../shared/useAction";
const props = defineProps<{ card: Card }>();
const emit = defineEmits<{ close: []; deleted: []; stale: [] }>();
const stale = ref(false);
const { busy, error, run } = useAction();
const collections = computed(
  () => props.card.collectionTitles?.join("、") ?? "",
);
function close() {
  if (!busy.value) emit("close");
}
function confirm() {
  void run(async () => {
    if (!props.card.membershipVersion || stale.value) return;
    try {
      await deleteAsset({
        id: props.card.id,
        query: { membershipVersion: props.card.membershipVersion },
      });
    } catch (e) {
      if (e instanceof ApiError && (e.status === 409 || e.status === 404)) {
        stale.value = true;
        emit("stale");
      }
      throw e;
    }
    emit("deleted");
  });
}
</script>
<template>
  <ConfirmDialog
    :title="$t('删除媒体')"
    :icon="FileIcon"
    :subject="card.filename ?? card.title"
    :confirm-label="$t(collections ? '确认移出并删除媒体' : '永久删除')"
    trash
    :busy="busy"
    :disabled="stale || !card.membershipVersion"
    :error="error && $t(error)"
    @cancel="close"
    @confirm="confirm"
  >
    <template #preview>
      <ReadingImage
        v-if="card.thumbnail"
        :src="listImageUrl(card)"
        class="preview"
        alt=""
      />
    </template>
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
  </ConfirmDialog>
</template>
<style scoped>
.preview {
  width: 100%;
  max-height: 24dvh;
  object-fit: contain;
}
</style>
