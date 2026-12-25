<script setup lang="ts">
import {
  computed,
  ref,
  shallowRef,
  reactive,
  watch,
  onBeforeUnmount,
} from "vue";
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRouter } from "vue-router";
import {
  listCreators,
  listStudios,
  type OrganizeCount,
  type OrganizeRequest,
  type OrganizeResult,
  type Card,
  type Studio,
  type Creator,
} from "@yochacha/api-client";
import {
  Notice,
  Button,
  ConfirmDialog,
  Modal,
  CheckBoxField,
  TextField,
  Images,
  Check,
  ChevronDown,
  Share2,
  X,
} from "@yochacha/ui";
import { translate as t } from "../../locale";
import { message, issueLabel } from "../../shared/format";
import { studioInput, creditResolver } from "../../shared/studio";
import { directOrigin } from "../media/variants";
import { listImageUrl } from "../media/listImages";
import ReadingImage from "../media/ReadingImage.vue";
import CreditsField from "../creators/CreditsField.vue";
import StudioDetails from "./StudioDetails.vue";
import OrganizePicker from "./OrganizePicker.vue";
import { draftFrom, useOrganize, type MergeDraft } from "./organize";

const props = defineProps<{
  albums?: Card[];
  source?: string;
  assetIds?: string[];
}>();
const emit = defineEmits<{
  close: [];
  done: [];
  selection: [cards: Card[]];
  uncertain: [];
}>();
const router = useRouter();
const merge = !!props.albums;
const cards = shallowRef(props.albums?.slice() ?? []);
const target = ref(cards.value[0]?.id);
const split = ref(false),
  keep = ref(false),
  name = ref("");
const picking = ref(!merge),
  coverMode = ref(false),
  editing = ref(false);
const result = shallowRef<OrganizeResult>();
const creators = shallowRef<Creator[]>([]),
  studios = shallowRef<Studio[]>([]);
const drafts = reactive(new Map<string, MergeDraft>());
const initialDrafts = new Map<string, string>();
const discard = shallowRef<{ names: string[]; apply: () => void }>();
function reviewDrafts(ids: string[], apply: () => void) {
  const names = ids.flatMap((id) => {
    const current = drafts.get(id);
    if (!current || JSON.stringify(current) === initialDrafts.get(id))
      return [];
    return [
      cards.value.find((c) => c.id === id)?.title ||
        current.title ||
        t("编辑合并后资料"),
    ];
  });
  if (names.length) discard.value = { names, apply };
  else apply();
}
function discardChanges() {
  const action = discard.value;
  discard.value = undefined;
  action?.apply();
}
function clearDraft(id: string) {
  drafts.delete(id);
  initialDrafts.delete(id);
  chosenCover.value.delete(id);
  if (target.value === id) editing.value = false;
}
const draft = computed(() => drafts.get(target.value ?? ""));
// Keep the last valid labels while editing temporarily invalid fields.
// Confirmation and permission notices always use the current preview.
const original = shallowRef(new Map<string, OrganizeCount>());
const presets = computed(() => {
  const unique = new Map<string, string[]>();
  for (const card of cards.value) {
    const names = original.value.get(card.id)?.creators;
    if (names?.length) unique.set(JSON.stringify(names), names);
  }
  return [...unique.values()];
});
const chosenCover = shallowRef(
  new Map<string, { card: Card; source: string; previous: string | null }>(),
);
const fieldsError = ref(""),
  opening = ref(false);
const validIssue = computed(
  () =>
    !draft.value?.issue ||
    (/^[1-9]\d*$/.test(draft.value.issue) &&
      Number(draft.value.issue) <= 4294967295),
);
const request = computed<OrganizeRequest | undefined>(() => {
  if (picking.value || result.value) return;
  if (merge) {
    if (!target.value || cards.value.length < 2) return;
    const d = draft.value;
    if (d && (!d.title.trim() || !validIssue.value)) return;
    return {
      kind: "merge",
      sourceIds: cards.value
        .map((a) => a.id)
        .filter((id) => id !== target.value),
      targetId: target.value,
      metadata: d
        ? {
            title: d.title.trim(),
            creators: creditResolver(creators.value)(d.creators),
            ...studioInput(d.studio, studios.value),
            cover: d.cover,
            issue: Number(d.issue),
          }
        : undefined,
    };
  }
  if (!props.source || !props.assetIds?.length) return;
  const base = {
    sourceId: props.source,
    assetIds: props.assetIds,
    keepSource: keep.value,
  };
  if (split.value)
    return name.value.trim()
      ? { kind: "split", ...base, newCollection: { title: name.value.trim() } }
      : undefined;
  if (target.value) return { kind: "move", ...base, targetId: target.value };
});
const {
  preview,
  busy,
  loading,
  pending,
  error,
  noop,
  conflicts,
  reload,
  submit,
} = useOrganize(request, (r) => {
  result.value = r;
  emit("done");
});
// The receipt key stays in memory. Do not lose it on browser Back while
// the result is unknown. Explicit close still refreshes the affected views.
onBeforeRouteLeave(() => !pending.value);
onBeforeRouteUpdate(() => !pending.value);
function protectPending(event: BeforeUnloadEvent) {
  if (!pending.value) return;
  event.preventDefault();
  event.returnValue = true;
}
window.addEventListener("beforeunload", protectPending);
onBeforeUnmount(() =>
  window.removeEventListener("beforeunload", protectPending),
);
const resetDrafts = computed(() =>
  conflicts.value.filter((id) => drafts.has(id)),
);
function reviewChanges() {
  const ids = resetDrafts.value;
  reviewDrafts(ids, () => {
    ids.forEach(clearDraft);
    reload();
  });
}
watch(preview, (value) => {
  if (!merge || !value) return;
  const map = new Map<string, OrganizeCount>();
  for (const count of value.counts) if (count.id) map.set(count.id, count);
  original.value = map;
});
const title = computed(() =>
  result.value
    ? t("整理完成")
    : coverMode.value
      ? t("选择封面")
      : merge
        ? t("保留哪个作品集？")
        : picking.value
          ? t("移动到…")
          : split.value
            ? t("拆分为新作品集")
            : t("确认移动"),
);
const label = computed(() =>
  merge
    ? t("确认合并")
    : keep.value
      ? split.value
        ? t("新建并加入")
        : t("确认加入")
      : split.value
        ? t("确认拆分")
        : t("确认移动"),
);
const dest = computed(() => preview.value?.counts.at(-1));
const sources = computed(() => preview.value?.counts.slice(0, -1) ?? []);
function switchTo(id: string) {
  target.value = id;
  editing.value = false;
  fieldsError.value = "";
}
function exclude(id: string) {
  cards.value = cards.value.filter((c) => c.id !== id);
  emit("selection", cards.value);
  // A removed collection may contain a manually picked cover.
  for (const [key, d] of drafts) {
    const choice = chosenCover.value.get(key);
    if (choice?.source !== id) continue;
    if (d.cover === choice.card.id) d.cover = choice.previous;
    chosenCover.value.delete(key);
  }
  if (target.value === id) switchTo(cards.value[0]!.id);
}
async function expand() {
  if (editing.value) {
    editing.value = false;
    return;
  }
  if (draft.value) {
    editing.value = true;
    return;
  }
  if (!target.value || !preview.value || opening.value) return;
  const key = target.value;
  const info = preview.value.target;
  opening.value = true;
  fieldsError.value = "";
  try {
    const [authors, labels] = await Promise.all([
      listCreators({}),
      listStudios(),
    ]);
    if (key !== target.value) return;
    creators.value = authors.items;
    studios.value = labels.items;
    if (!drafts.has(key)) {
      const initial = draftFrom(info);
      initialDrafts.set(key, JSON.stringify(initial));
      drafts.set(key, initial);
    }
    editing.value = true;
  } catch (e) {
    fieldsError.value = message(e);
  } finally {
    opening.value = false;
  }
}
function reset() {
  const id = target.value;
  if (id) reviewDrafts([id], () => clearDraft(id));
}
function pick(card: Card, source?: string) {
  if (coverMode.value && draft.value && target.value && source) {
    const existing = chosenCover.value.get(target.value);
    const previous =
      existing && draft.value.cover === existing.card.id
        ? existing.previous
        : draft.value.cover;
    chosenCover.value.set(target.value, { card, source, previous });
    draft.value.cover = card.id;
    coverMode.value = false;
  } else {
    target.value = card.id;
    split.value = false;
    picking.value = false;
  }
}
function close() {
  if (busy.value || discard.value) return;
  if (coverMode.value) coverMode.value = false;
  else if (!pending.value && !result.value && drafts.size)
    reviewDrafts([...drafts.keys()], () => emit("close"));
  else {
    if (pending.value) emit("uncertain");
    emit("close");
  }
}
const displayedCover = computed(() =>
  target.value && draft.value?.cover
    ? (chosenCover.value.get(target.value)?.card ??
      cards.value.find((a) => a.id === target.value))
    : undefined,
);
</script>
<template>
  <Modal :open="true" :title="title" :busy="busy" @update:open="close">
    <div class="stack organize">
      <template v-if="result">
        <Notice tone="success">
          {{ $t("整理后共 {count} 项作品", { count: result.targetCount }) }}
        </Notice>
        <footer class="modal-actions">
          <Button @click="close">{{ $t("关闭") }}</Button><Button
            variant="primary"
            @click="
              router.push('/collections/' + result.targetId);
              close();
            "
            >{{ $t("查看作品集") }}</Button
          >
        </footer>
      </template>
      <OrganizePicker
        v-else-if="picking || coverMode"
        :albums="coverMode ? cards : undefined"
        :source="source"
        @pick="pick"
        @create="
          split = true;
          picking = false;
        "
        @back="
          coverMode
            ? (coverMode = false)
            : target || split
              ? (picking = false)
              : close()
        "
      />
      <template v-else>
        <fieldset :disabled="!!pending || opening" class="stack">
          <template v-if="merge">
            <div class="destinations">
              <div
                v-for="a in cards"
                :key="a.id"
                class="inline entry"
                :class="{ active: target === a.id }"
              >
                <button
                  class="inline pick"
                  type="button"
                  :aria-pressed="target === a.id"
                  @click="switchTo(a.id)"
                >
                  <ReadingImage
                    v-if="listImageUrl(a)"
                    :src="listImageUrl(a)"
                    :direct="directOrigin()"
                    alt=""
                    loading="lazy"
                  /><Images v-else />
                  <span class="desc"
                    ><b
                      class="truncate"
                      :title="original.get(a.id)?.title ?? a.title"
                      >{{ original.get(a.id)?.title ?? a.title }}</b
                    ><small class="truncate">{{
                      [
                        original.get(a.id)?.creators.join(" · ") ?? a.author,
                        a.studio,
                        a.issue ? issueLabel(a.issue) : "",
                        t("{count} 项作品", {
                          count: original.get(a.id)?.before ?? a.count,
                        }),
                      ]
                        .filter(Boolean)
                        .join(" · ")
                    }}</small></span
                  >
                  <span v-if="target === a.id" class="inline accent"
                    ><Check />{{ $t("保留") }}</span
                  ><small v-else>{{ $t("并入") }}</small>
                </button>
                <button
                  v-if="cards.length > 2"
                  class="icon"
                  :aria-label="$t('取消选择 {name}', { name: a.title })"
                  @click="exclude(a.id)"
                >
                  <X />
                </button>
              </div>
            </div>
            <div class="row edit-line">
              <b class="truncate">{{
                draft?.title ?? preview?.target.title
              }}</b>
              <button
                class="inline accent"
                :disabled="!draft && !preview"
                :aria-expanded="editing"
                @click="expand"
              >
                {{ $t("编辑合并后资料") }}<ChevronDown />
              </button>
            </div>
            <Notice v-if="fieldsError" tone="error">
              {{ $t(fieldsError) }}
            </Notice>
            <div v-if="editing && draft" class="stack editor">
              <TextField
                :label="$t('作品集名称')"
                v-model="draft.title"
                required
              />
              <Notice v-if="!draft.title.trim()" tone="error">
                {{ $t("请填写作品集名称") }}
              </Notice>
              <CreditsField v-model="draft.creators" :options="creators" />
              <div v-if="presets.length" class="presets inline">
                <small>{{ $t("使用已有署名") }}</small>
                <button
                  v-for="names in presets"
                  :key="JSON.stringify(names)"
                  class="accent truncate"
                  :title="names.join(' · ')"
                  @click="draft.creators = names.slice()"
                >
                  {{ names.join(" · ") }}
                </button>
              </div>
              <StudioDetails
                v-model="draft.studio"
                :studios="studios"
                :issue="draft.issue"
                :collection="target"
                inline
              />
              <TextField
                v-model="draft.issue"
                type="number"
                min="1"
                max="4294967295"
                :label="$t('期号（可选）')"
              />
              <Notice v-if="!validIssue" tone="error">{{
                $t("期号应为正整数")
              }}</Notice>
              <div class="inline cover">
                <ReadingImage
                  v-if="displayedCover && listImageUrl(displayedCover)"
                  :src="listImageUrl(displayedCover)"
                  :direct="directOrigin()"
                  alt=""
                />
                <Button @click="coverMode = true">{{ $t("选择封面") }}</Button>
                <Button
                  :disabled="!draft.cover"
                  variant="ghost"
                  @click="draft.cover = null"
                  >{{ $t("自动选择") }}</Button
                >
              </div>
              <Button variant="ghost" @click="reset">{{
                $t("恢复目标资料")
              }}</Button>
            </div>
          </template>
          <template v-else>
            <div class="row">
              <span>{{
                $t("已选 {count} 项", { count: assetIds?.length ?? 0 })
              }}</span><Button variant="ghost" @click="picking = true">{{
                $t("更换目标")
              }}</Button>
            </div>
            <template v-if="split"
              ><TextField
                v-model="name"
                required
                :label="$t('作品集名称')"
              /><small>{{ $t("新作品集仅自己可见") }}</small></template
            >
            <CheckBoxField v-model="keep" :label="$t('同时保留在原作品集')" />
          </template>
        </fieldset>
        <div v-if="preview && dest" class="stack" aria-live="polite">
          <div class="summary">
            <div v-if="!merge" class="row">
              <span class="truncate">{{ sources[0]?.title }}</span><b
                >{{ sources[0]?.before }} → {{ sources[0]?.after }}</b
              >
            </div>
            <div class="row">
              <span class="target-title">{{ preview.target.title }}</span><b
                >{{ dest.before }} → {{ dest.after }}</b
              >
            </div>
            <small v-if="!split">{{
              [
                ...preview.target.creators,
                preview.target.studio,
                preview.target.issue ? issueLabel(preview.target.issue) : "",
              ]
                .filter(Boolean)
                .join(" · ")
            }}</small>
            <small>{{
              $t("新增 {added} 项，跳过 {overlap} 次重复收录", {
                added: preview.addedCount,
                overlap: preview.overlapCount,
              })
            }}</small>
            <small v-if="merge">{{
              $t("其余 {count} 个作品集将移除，原文件保留。", {
                count: preview.removedCollectionIds.length,
              })
            }}</small>
            <small v-if="!merge && !keep && sources[0]?.after === 0">{{
              $t("原作品集将保留为空集")
            }}</small>
            <small v-if="!merge && sources[0]?.removesCover">{{
              $t("当前手选封面将恢复为自动选择。")
            }}</small>
          </div>
          <Notice
            v-if="preview.targetRecipientCount"
            class="notice"
            :icon="Share2"
            tone="warning"
            role="note"
          >
            <span v-if="preview.addedCount">{{
              $t(
                "目标已共享给 {people} 人，他们可查看并下载新增的 {count} 项作品。",
                {
                  people: preview.targetRecipientCount,
                  count: preview.addedCount,
                },
              )
            }}</span>
            <span v-else>{{
              $t("目标已共享给 {people} 人。", {
                people: preview.targetRecipientCount,
              })
            }}</span>
            <small class="recipients"
              ><bdi v-for="(user, i) in preview.targetRecipients" :key="user"
                >{{ i ? " · " : "" }}{{ user }}</bdi
              ></small
            >
          </Notice>
          <template v-for="c in sources" :key="c.id ?? ''">
            <small v-if="c.recipients && merge">{{
              $t("「{name}」将停止共享，接收者不会自动转移。", {
                name: c.title,
              })
            }}</small>
            <small v-else-if="c.recipients && !keep">{{
              $t("原接收者将无法通过「{name}」访问移出的作品。", {
                name: c.title,
              })
            }}</small>
          </template>
          <p v-if="noop">{{ $t("作品已全部收录") }}</p>
        </div>
        <Notice v-if="error" tone="error">{{ $t(error) }}</Notice>
        <footer class="modal-actions">
          <Button :disabled="busy" @click="close">{{
            pending ? $t("关闭") : $t("取消")
          }}</Button>
          <Button v-if="error && !pending" @click="reviewChanges">{{
            resetDrafts.length ? $t("重置草稿并重新预览") : $t("重新预览")
          }}</Button>
          <Button
            v-else
            :variant="merge && !pending ? 'danger' : 'primary'"
            :class="{ 'confirm-danger': merge && !pending }"
            :disabled="!preview || noop || opening"
            :loading="busy || loading"
            @click="submit"
            >{{ pending && !busy ? $t("核对结果") : label }}</Button
          >
        </footer>
      </template>
    </div>
    <ConfirmDialog
      v-if="discard"
      :title="$t('放弃未保存的更改？')"
      :icon="Images"
      :subject="discard.names.join('、')"
      :confirm-label="$t('放弃更改')"
      @cancel="discard = undefined"
      @confirm="discardChanges"
    >
      <p>{{ $t("本页尚未保存的资料、封面和作品变更将丢失。") }}</p>
    </ConfirmDialog>
  </Modal>
</template>
<style scoped>
.organize,
.organize .stack,
.destinations {
  grid-template-columns: minmax(0, 1fr);
}
.organize {
  gap: 14px;
  overflow-wrap: anywhere;
}
.presets {
  gap: 8px;
  flex-wrap: wrap;
}
.presets button {
  max-width: 100%;
  border-radius: 6px;
  padding: 4px 8px;
  background: #7577ef20;
}
.organize fieldset {
  min-width: 0;
  margin: 0;
  padding: 0;
  border: none;
  gap: 12px;
}
.organize small {
  color: var(--muted);
  display: block;
  line-height: 1.6;
}
.organize b {
  font-weight: 550;
}
.organize .row {
  gap: 10px;
}
.organize .row b:last-child {
  white-space: nowrap;
}
.destinations {
  display: grid;
  gap: 6px;
  max-height: 35dvh;
  overflow: auto;
  overscroll-behavior: contain;
}
.entry {
  border-radius: 12px;
  border: 1px solid transparent;
  min-width: 0;
  gap: 0;
  padding-right: 4px;
}
.entry:hover {
  background: var(--glass);
}
.entry.active {
  background: #7577ef20;
  border-color: var(--accent);
}
.pick {
  flex: 1;
  min-width: 0;
  padding: 9px;
  gap: 10px;
  text-align: left;
}
.pick img,
.cover img,
.pick > svg {
  width: 50px;
  height: 46px;
  object-fit: cover;
  border-radius: 8px;
  flex: none;
}
.desc {
  flex: 1;
  min-width: 0;
}
.desc b {
  display: block;
}
.accent {
  color: var(--accent);
  font-size: 13px;
  gap: 4px;
}
.edit-line .accent {
  flex: none;
  min-height: 40px;
}
.accent[aria-expanded="true"] svg {
  transform: rotate(180deg);
}
.summary {
  background: var(--glass);
  padding: 12px 14px;
  border-radius: 12px;
  line-height: 1.7;
}
.summary .row + .row {
  margin-top: 5px;
}
.summary b {
  color: var(--accent);
}
.recipients {
  display: block;
}
.cover,
.edit-line {
  flex-wrap: wrap;
}
/* Keep confirmation after the disclosure, including at high zoom. */
.target-title {
  min-width: 0;
  overflow-wrap: anywhere;
}
.organize footer .btn {
  max-width: 100%;
  height: auto;
  white-space: normal;
}
.organize footer {
  justify-content: flex-end;
  gap: 10px;
  padding-top: 6px;
  flex-wrap: wrap;
}
@media (max-width: 420px) {
  .organize,
  .organize .stack {
    gap: 7px;
  }
  .pick {
    padding: 6px;
    gap: 6px;
  }
  .pick img,
  .pick > svg {
    width: 34px;
    height: 36px;
  }
  .entry .icon {
    width: 32px;
    min-width: 32px;
  }
  .edit-line > b {
    max-width: 40%;
  }
  .summary,
  .notice {
    padding: 8px 10px;
    line-height: 1.5;
  }
}
.editor {
  border-top: 1px solid var(--line);
  padding-top: 12px;
}
</style>
