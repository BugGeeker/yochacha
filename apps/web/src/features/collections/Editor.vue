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
import { Button, Modal, TextField, TagField } from "@yochacha/ui";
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
const albums = ref<Summary[]>([]);
const destination = computed(() =>
  albums.value.find((a) => a.id === target.value),
);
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
    @update:open="emit('close')"
  >
    <div class="stack">
      <p v-if="error" class="error" role="alert">{{ $t(error) }}</p>
      <Sharing v-if="share && c" :c="c" />
      <form v-else class="stack" @submit.prevent="save">
        <TextField :label="$t('名称')" v-model="title" required />
        <CategoryField v-model="category" :inherit="!!c" />
        <div v-if="c" class="inline">
          <label
            >{{ $t("年份")
            }}<input type="number" min="1" max="9999" v-model="year" /></label
          ><label
            >{{ $t("卷号或期号")
            }}<input type="number" min="1" v-model="edition"
          /></label>
        </div>
        <div
          v-if="album"
          class="inline credit-fields"
          :class="{ multi: names.length > 1 }"
        >
          <CreditsField v-model="names" :options="creators" />
          <TextField
            :label="$t('期号（可选）')"
            type="number"
            min="1"
            max="4294967295"
            step="1"
            :placeholder="$t('例如 12')"
            v-model="issue"
          />
        </div>
        <TextField v-else :label="$t('单件署名（可选）')" v-model="author" />
        <StudioDetails
          v-if="album"
          v-model="studio"
          :studios="studios"
          :issue="issue"
        />
        <TagField v-model="tags" v-model:pending="pending" />
        <label v-if="albums.length" class="field"
          >{{ $t("同时加入作品集")
          }}<select v-model="target" :disabled="busy">
            <option value="">{{ $t("保持现有归属") }}</option>
            <option v-for="a in albums" :key="a.id" :value="a.id">
              {{ collectionLabel(a)
              }}{{
                a.recipients
                  ? $t(" · 将同步给 {count} 人", { count: a.recipients })
                  : ""
              }}
            </option>
          </select></label
        >
        <template v-if="destination?.recipients">
          <small>{{
            $t("已共享给 {count} 人。接收者也可下载自动保留的原文件。", {
              count: destination.recipients,
            })
          }}</small>
          <label
            ><input type="checkbox" v-model="confirmed" :disabled="busy" />
            {{ $t("确认加入已共享作品集") }}</label
          >
        </template>
        <footer class="inline">
          <Button
            type="submit"
            variant="primary"
            :disabled="busy || needsConfirmation"
            >{{ $t("保存") }}</Button
          >
        </footer>
      </form>
    </div>
  </Modal>
</template>
<style scoped>
.credit-fields {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 110px;
  gap: 12px;
}
.credit-fields.multi {
  grid-template-columns: minmax(0, 1fr);
}
</style>
