<script setup lang="ts">
import CategoryField from "../../shared/CategoryField.vue";
import CreditsField from "../creators/CreditsField.vue";
import StudioDetails from "./StudioDetails.vue";
import { creditResolver, studioInput } from "../../shared/studio";
import type { Studio } from "@yochacha/api-client";
import Sharing from "./Sharing.vue";
import { editItem, newCollection } from "./metadata";
import { listCreators, listCollections } from "@yochacha/api-client";

import { computed, ref, onMounted, watch } from "vue";
import { useAction } from "../../shared/useAction";
import { type Card, type Creator, type Summary } from "@yochacha/api-client";
import { collectionLabel, message } from "../../shared/format";
import { translate as t } from "../../locale";
import {
  Notice,
  Button,
  ConfirmDialog,
  Images,
  FileIcon,
  Modal,
  CheckBoxField,
  SelectField,
  TextField,
  TagField,
} from "@yochacha/ui";
import { checkedTags } from "./checkedTags";
const props = defineProps<{
  card?: Card;
  creator?: string;
  studios: Studio[];
  studio?: string;
  share?: boolean;
}>();
const emit = defineEmits<{ close: []; saved: [] }>();
const c = props.card,
  album = !c;
const sharing = ref<InstanceType<typeof Sharing>>();
const { run, busy, error } = useAction();
const studio = ref(props.studio ?? "");
const category = ref(c?.category ?? ""),
  edition = ref(c?.edition ?? ""),
  year = ref(c?.publicationYear ?? "");
const title = ref(c?.title ?? ""),
  author = ref(c?.author ?? ""),
  names = ref(props.creator ? [props.creator] : []),
  issue = ref(c?.issue ? String(c.issue) : ""),
  creators = ref<Creator[]>([]),
  tags = ref(c?.tags.slice() ?? []),
  pending = ref(""),
  target = ref("");
const discarding = ref(false);
function draft() {
  return JSON.stringify([
    title.value,
    author.value,
    names.value,
    issue.value,
    studio.value,
    category.value,
    edition.value,
    year.value,
    tags.value,
    pending.value,
    target.value,
  ]);
}
const original = draft();
function close() {
  if (busy.value || discarding.value) return;
  if (!props.share && draft() !== original) discarding.value = true;
  else emit("close");
}
const albums = ref<Summary[]>([]);
const destination = computed(() =>
  albums.value.find((a) => a.id === target.value),
);
const emptyValue = "\u0000";
const targetOptions = computed(() => [
  { value: emptyValue, label: t("保持现有归属") },
  ...albums.value.map((a) => ({
    value: a.id,
    label:
      collectionLabel(a) +
      (a.recipients
        ? t(" · 将同步给 {count} 人", { count: a.recipients })
        : ""),
  })),
]);
function setTarget(value: string) {
  target.value = value === emptyValue ? "" : value;
}
const confirmed = ref(false);
const needsConfirmation = computed(
  () => !!destination.value?.recipients && !confirmed.value,
);
watch(
  destination,
  () => {
    confirmed.value = false;
  },
  { flush: "sync" },
);
onMounted(() =>
  run(async () => {
    if (props.share) return;
    if (album) creators.value = (await listCreators({})).items;
    else albums.value = (await listCollections()).items;
  }),
);
function save() {
  void run(async () => {
    const labels = checkedTags(tags.value, pending.value);
    if (c) {
      if (needsConfirmation.value) return;
      try {
        await editItem(
          c.id,
          title.value,
          author.value,
          labels,
          destination.value,
          category.value,
          Number(edition.value),
          Number(year.value),
        );
      } catch (e) {
        if (message(e) === "共享范围已变化，请重新确认") {
          confirmed.value = false;
          albums.value = (await listCollections()).items;
        }
        throw e;
      }
    } else
      await newCollection(
        title.value,
        creditResolver(creators.value)(names.value),
        Number(issue.value),
        labels,
        category.value,
        studioInput(studio.value, props.studios),
      );
    emit("saved");
  });
}
</script>
<template>
  <Modal
    :open="true"
    :title="
      share ? $t('共享作品集') : album ? $t('新建作品集') : $t('作品详情')
    "
    :busy="busy || sharing?.submitting"
    @update:open="close"
  >
    <div class="stack">
      <Sharing ref="sharing" v-if="share && c" :c="c" />
      <form v-else class="stack" @submit.prevent="save">
        <TextField :label="$t('名称')" v-model="title" required />
        <CategoryField
          v-if="c?.kind === 'pdf'"
          v-model="category"
          :inherit="!!c"
        />
        <div v-if="c" class="inline">
          <label
            >{{ $t("年份")
            }}<input type="number" min="1" max="9999" v-model="year" /></label
          ><label
            >{{ $t("卷号或期号")
            }}<input type="number" min="1" v-model="edition"
          /></label>
        </div>
        <template v-if="album">
          <CreditsField v-model="names" :options="creators" :disabled="busy" />
          <TextField
            :label="$t('期号（可选）')"
            type="number"
            min="1"
            max="4294967295"
            step="1"
            :placeholder="$t('例如 12')"
            v-model="issue"
          />
        </template>
        <TextField v-else :label="$t('单件署名（可选）')" v-model="author" />
        <StudioDetails
          v-if="album"
          v-model="studio"
          :studios="studios"
          :issue="issue"
        />
        <TagField v-model="tags" v-model:pending="pending" />
        <div v-if="albums.length" class="field">
          <span>{{ $t("同时加入作品集") }}</span>
          <SelectField
            :label="$t('同时加入作品集')"
            :options="targetOptions"
            :model-value="target || emptyValue"
            :disabled="busy"
            @update:model-value="setTarget"
          />
        </div>
        <template v-if="destination?.recipients">
          <small>{{
            $t("已共享给 {count} 人。接收者也可下载自动保留的原文件。", {
              count: destination.recipients,
            })
          }}</small>
          <CheckBoxField
            v-model="confirmed"
            :disabled="busy"
            :label="$t('确认加入已共享作品集')"
          />
        </template>
        <Notice v-if="error" tone="error">{{ $t(error) }}</Notice>
        <footer class="modal-actions">
          <Button :disabled="busy" @click="close">{{ $t("取消") }}</Button>
          <Button
            type="submit"
            variant="primary"
            :loading="busy"
            :disabled="needsConfirmation"
            >{{ $t("保存") }}</Button
          >
        </footer>
      </form>
    </div>
    <ConfirmDialog
      v-if="discarding"
      :title="$t('放弃修改')"
      :subject="title.trim() || c?.title || $t('新建作品集')"
      :icon="album ? Images : FileIcon"
      :confirm-label="$t('放弃更改')"
      @cancel="discarding = false"
      @confirm="emit('close')"
    >
      <p>{{ $t("放弃尚未保存的修改？") }}</p>
    </ConfirmDialog>
  </Modal>
</template>
