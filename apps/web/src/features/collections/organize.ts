import { computed, ref, shallowRef, watch, type ComputedRef } from "vue";
import {
  ApiError,
  previewCollectionOrganize,
  commitCollectionOrganize,
  type OrganizePreview,
  type OrganizeRequest,
  type OrganizeCommit,
  type OrganizeResult,
  type OrganizeInfo,
  type Card,
} from "@yochacha/api-client";
import { message } from "../../shared/format";

export const draftFrom = (info: OrganizeInfo) => ({
  title: info.title,
  creators: info.creators.slice(),
  issue: info.issue ? String(info.issue) : "",
  cover: info.cover ?? null,
  studio: info.studio ?? "",
});
export type MergeDraft = ReturnType<typeof draftFrom>;

export function toggleAlbums(current: Card[], cards: Card[]) {
  const next = new Map(current.map((c) => [c.id, c]));
  const allowed = cards.filter((c) => c.kind === "collection" && !c.grant);
  const remove = allowed.every((c) => next.has(c.id));
  for (const c of allowed)
    if (remove) next.delete(c.id);
    else next.set(c.id, c);
  return [...next.values()];
}

// crypto.randomUUID is unavailable for a LAN deployment served over HTTP.
function operationId() {
  return (
    crypto.randomUUID?.() ??
    Array.from(crypto.getRandomValues(new Uint8Array(16)), (v) =>
      v.toString(16).padStart(2, "0"),
    ).join("")
  );
}
export function useOrganize(
  request: ComputedRef<OrganizeRequest | undefined>,
  complete: (r: OrganizeResult) => void,
) {
  const preview = shallowRef<OrganizePreview>(),
    error = ref(""),
    loading = ref(false);
  const pending = shallowRef<OrganizeCommit>(),
    busy = ref(false),
    attempt = ref(0);
  const accepted = shallowRef<OrganizeRequest>();
  // Re-previewing after a keystroke must not silently accept concurrent
  // changes to the members, credits or audience of a previously seen album.
  const snapshots = new Map<string, string>();
  const conflicts = shallowRef<string[]>([]);
  function reload() {
    for (const id of conflicts.value) snapshots.delete(id);
    attempt.value++;
  }
  watch(
    [request, attempt],
    ([req], _, cleanup) => {
      preview.value = undefined;
      conflicts.value = [];
      accepted.value = undefined;
      error.value = "";
      loading.value = !!req;
      if (!req) return;
      const controller = new AbortController();
      const timer = setTimeout(async () => {
        try {
          const result = await previewCollectionOrganize(
            { body: req },
            controller.signal,
          );
          if (controller.signal.aborted) return;
          const changed: string[] = [];
          for (const { id, snapshot } of result.counts) {
            if (!id) continue;
            const previous = snapshots.get(id);
            if (previous !== undefined && previous !== snapshot)
              changed.push(id);
            else snapshots.set(id, snapshot);
          }
          if (changed.length) {
            conflicts.value = changed;
            error.value = "作品集内容或共享范围已变化，请重新核对。";
            return;
          }
          accepted.value = req;
          preview.value = result;
        } catch (e) {
          if (!controller.signal.aborted) error.value = message(e);
        } finally {
          if (!controller.signal.aborted) loading.value = false;
        }
      }, 180);
      cleanup(() => {
        clearTimeout(timer);
        controller.abort();
      });
    },
    { immediate: true },
  );
  const noop = computed(
    () =>
      accepted.value?.kind === "move" &&
      accepted.value.keepSource &&
      preview.value?.addedCount === 0,
  );
  async function submit() {
    if (busy.value || noop.value) return;
    if (!pending.value) {
      if (!preview.value || !accepted.value || accepted.value !== request.value)
        return;
      pending.value = {
        operationId: operationId(),
        request: accepted.value,
        previewToken: preview.value.previewToken,
      };
    }
    busy.value = true;
    error.value = "";
    let result: OrganizeResult;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 120_000);
    try {
      result = await commitCollectionOrganize(
        { body: pending.value },
        controller.signal,
      );
    } catch (e) {
      // A proxy timeout or a rate-limited retry cannot rule out an earlier
      // successful commit. Keep the original receipt key and frozen request.
      if (
        e instanceof ApiError &&
        e.status < 500 &&
        ![408, 425, 429].includes(e.status)
      ) {
        pending.value = undefined;
        preview.value = undefined;
        error.value = message(e);
      } else error.value = "提交结果尚未确认，请重试以核对结果";
      return;
    } finally {
      clearTimeout(timeout);
      busy.value = false;
    }
    pending.value = undefined;
    preview.value = undefined;
    accepted.value = undefined;
    complete(result);
  }
  return {
    preview,
    loading,
    noop,
    busy,
    pending,
    error,
    submit,
    conflicts,
    reload,
  };
}
