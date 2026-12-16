<script setup lang="ts">
import {
  createCreator,
  createStudio,
  renameStudio,
  deleteStudio,
  renameCreator,
  deleteCreator,
} from "@yochacha/api-client";

import { ref } from "vue";
import { Button, Modal, TextField } from "@yochacha/ui";
import { useAction } from "../../shared/useAction";
import { type Creator } from "@yochacha/api-client";
const props = defineProps<{ creator?: Creator; studio?: boolean }>();
const emit = defineEmits<{ close: []; done: [id?: string] }>();
const name = ref(props.creator?.name ?? "");
const { run, busy, error } = useAction();
function save() {
  void run(async () => {
    if (props.creator) {
      await (props.studio ? renameStudio : renameCreator)({
        id: props.creator.id,
        body: { name: name.value },
      });
      emit("done", props.creator.id);
    } else {
      const result = await (props.studio ? createStudio : createCreator)({
        body: { name: name.value },
      });
      emit("done", result.id);
    }
  });
}
function remove() {
  void run(async () => {
    if (!props.creator) return;
    await (props.studio ? deleteStudio : deleteCreator)({
      id: props.creator.id,
    });
    emit("done");
  });
}
</script>
<template>
  <Modal
    :open="true"
    :title="
      studio
        ? creator
          ? $t('编辑厂牌')
          : $t('新建厂牌')
        : creator
          ? $t('编辑创作者')
          : $t('新建创作者')
    "
    @update:open="emit('close')"
  >
    <form class="stack" @submit.prevent="save">
      <TextField
        :label="studio ? $t('厂牌名称') : $t('创作者名称')"
        v-model="name"
        autocomplete="off"
        required
      />
      <small v-if="creator">{{
        studio
          ? $t("更名将同步到该厂牌的所有作品集。")
          : $t("更名将同步到该创作者名下的所有作品集。")
      }}</small>
      <p role="alert" class="error" v-if="error">{{ $t(error) }}</p>
      <div class="row">
        <Button
          v-if="creator?.count === 0"
          :disabled="busy"
          variant="danger"
          @click="remove"
          >{{ $t("移除空目录") }}</Button
        >
        <Button
          type="submit"
          :disabled="busy || !name.trim()"
          variant="primary"
          >{{ $t("保存") }}</Button
        >
      </div>
    </form>
  </Modal>
</template>
