<script setup lang="ts">
import { ref, shallowRef, watch } from "vue";
import { getGallery, getCollectionPage, type Card } from "@yochacha/api-client";
import {
  Notice,
  Button,
  TextField,
  Images,
  Plus,
  ChevronRight,
} from "@yochacha/ui";
import { listImageUrl } from "../media/listImages";
import { directOrigin } from "../media/variants";
import ReadingImage from "../media/ReadingImage.vue";
import { issueLabel, message } from "../../shared/format";

const props = defineProps<{ source?: string; albums?: Card[] }>();
const emit = defineEmits<{
  pick: [card: Card, scope?: string];
  create: [];
  back: [];
}>();
const search = ref(""),
  scope = ref(props.albums?.[0]?.id);
const items = shallowRef<Card[]>([]),
  cursor = ref<string>(),
  loading = ref(false),
  error = ref("");
let controller: AbortController;
async function load() {
  const signal = controller.signal;
  loading.value = true;
  error.value = "";
  try {
    const after = cursor.value;
    const page = scope.value
      ? await getCollectionPage(
          { id: scope.value, query: { after, limit: 24 } },
          signal,
        )
      : await getGallery(
          {
            query: {
              view: "collections",
              query: search.value.trim(),
              cursor: after,
            },
          },
          signal,
        );
    if (signal.aborted) return;
    items.value = items.value.concat(
      page.items.filter((c) => !c.grant && c.id !== props.source),
    );
    cursor.value = page.nextCursor ?? undefined;
  } catch (e) {
    if (!signal.aborted) error.value = message(e);
  } finally {
    if (!signal.aborted) loading.value = false;
  }
}
watch(
  [search, scope],
  (_, __, cleanup) => {
    items.value = [];
    cursor.value = undefined;
    error.value = "";
    loading.value = true;
    const ctrl = (controller = new AbortController());
    const timer = setTimeout(load, search.value ? 200 : 0);
    cleanup(() => {
      clearTimeout(timer);
      ctrl.abort();
    });
  },
  { immediate: true },
);
</script>
<template>
  <div class="stack">
    <div v-if="albums" class="tabs inline">
      <Button
        v-for="a in albums"
        :key="a.id"
        :aria-pressed="scope === a.id"
        :variant="scope === a.id ? 'primary' : undefined"
        @click="scope = a.id"
        >{{ a.title }}</Button
      >
    </div>
    <template v-else>
      <TextField
        v-model="search"
        type="search"
        :label="$t('搜索名称或创作者')"
        autocomplete="off"
      />
      <Button class="create" @click="emit('create')"
        ><Plus />{{ $t("拆分为新作品集") }}</Button
      >
    </template>
    <div class="choices" :class="{ covers: albums }">
      <button
        v-for="card in items"
        :key="card.id"
        type="button"
        class="option"
        @click="emit('pick', card, scope)"
      >
        <ReadingImage
          v-if="listImageUrl(card)"
          :src="listImageUrl(card)"
          :direct="directOrigin()"
          loading="lazy"
          alt=""
        />
        <Images v-else />
        <span class="truncate"
          >{{ card.title
          }}<small v-if="!albums" class="truncate">{{
            [
              card.author && card.creatorCount && card.creatorCount > 1
                ? card.author + " +" + (card.creatorCount - 1)
                : card.author,
              card.studio,
              card.issue ? issueLabel(card.issue) : "",
              $t("{count} 项作品", { count: card.count }),
            ]
              .filter(Boolean)
              .join(" · ")
          }}</small></span
        >
        <ChevronRight v-if="!albums" />
      </button>
    </div>
    <Notice v-if="error" tone="error">{{ $t(error) }}</Notice>
    <Button
      v-if="cursor || error || loading"
      :loading="loading"
      @click="load"
      >{{ $t(error ? "重试" : "加载更多") }}</Button
    >
    <p v-else-if="!items.length" class="muted">{{ $t("没有可选内容") }}</p>
    <footer>
      <Button @click="emit('back')">{{ $t("返回") }}</Button>
    </footer>
  </div>
</template>
<style scoped>
.tabs {
  flex-wrap: wrap;
}
.tabs .btn {
  max-width: 100%;
  white-space: normal;
  height: auto;
  overflow-wrap: anywhere;
}
.create {
  color: var(--accent);
  justify-content: flex-start;
}
.choices {
  display: grid;
  gap: 4px;
  max-height: 45dvh;
  overflow: auto;
  overscroll-behavior: contain;
  min-width: 0;
}
.option {
  display: flex;
  align-items: center;
  gap: 12px;
  text-align: left;
  min-width: 0;
  padding: 9px;
  border-radius: 10px;
}
.option:hover,
.option:focus-visible {
  background: var(--glass);
}
.option img,
.option > svg:first-child {
  width: 52px;
  height: 48px;
  object-fit: cover;
  border-radius: 8px;
}
.option span {
  flex: 1;
}
.option small {
  display: block;
  margin-top: 4px;
  color: var(--muted);
}
.covers {
  grid-template-columns: repeat(auto-fill, minmax(90px, 1fr));
}
.covers .option {
  display: grid;
  gap: 5px;
  padding: 5px;
}
.covers .option img,
.covers .option > svg {
  width: 100%;
  height: 80px;
}
.covers span {
  font-size: 12px;
}
</style>
