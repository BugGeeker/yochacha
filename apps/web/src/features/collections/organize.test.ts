import { afterEach, expect, it, vi } from "vitest";
import { computed, effectScope, nextTick, ref } from "vue";
import * as api from "@yochacha/api-client";
import { draftFrom, toggleAlbums, useOrganize } from "./organize";
vi.mock("../../shared/format", () => ({ message: (e: Error) => e.message }));

const scope = () => {
  const s = effectScope();
  scopes.push(s);
  return s;
};
const scopes: ReturnType<typeof effectScope>[] = [];
afterEach(() => {
  scopes.splice(0).forEach((s) => s.stop());
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("selects only loaded, owned collections and retains picks across searches", () => {
  const card = (id: string, grant: string | null = null) =>
    ({ id, kind: "collection", grant }) as api.Card;
  const a = card("A"),
    b = card("B"),
    c = card("C");
  const picked = toggleAlbums(
    [a],
    [b, card("shared", "grant"), c, { ...a, id: "asset", kind: "image" }],
  );
  expect(picked).toEqual([a, b, c]);
  expect(toggleAlbums(picked, [b, c])).toEqual([a]);
  expect(toggleAlbums([a, c], [b, c])).toEqual([a, c, b]);
});

it("keeps ordered credits independent between target drafts", () => {
  const info = {
    title: "A",
    creators: ["One", "Two"],
    issue: 0,
    tags: [],
  } as api.OrganizeInfo;
  const edited = draftFrom(info);
  edited.creators.reverse();
  expect(draftFrom(info).creators).toEqual(["One", "Two"]);
  expect(edited.issue).toBe("");
});

function start() {
  vi.useFakeTimers();
  const keep = ref(false);
  const request = computed<api.OrganizeRequest>(() => ({
    kind: "move",
    sourceId: "A",
    targetId: "B",
    assetIds: ["1"],
    keepSource: keep.value,
  }));
  const done = vi.fn();
  const preview = vi.spyOn(api, "previewCollectionOrganize");
  const commit = vi.spyOn(api, "commitCollectionOrganize");
  return {
    keep,
    done,
    commit,
    ...scope().run(() => useOrganize(request, done))!,
    previewApi: preview,
  };
}
const response = (previewToken: string, addedCount = 1) =>
  ({ previewToken, addedCount, counts: [] }) as unknown as api.OrganizePreview;
it("discards late previews and blocks a keep-only duplicate", async () => {
  const state = start();
  let resolve!: (r: api.OrganizePreview) => void;
  state.previewApi
    .mockReturnValueOnce(
      new Promise((r) => {
        resolve = r;
      }),
    )
    .mockResolvedValueOnce(response("latest", 0));
  await vi.advanceTimersByTimeAsync(200);
  state.keep.value = true;
  await nextTick();
  await vi.advanceTimersByTimeAsync(200);
  resolve(response("stale"));
  await nextTick();
  expect(state.preview.value?.previewToken).toBe("latest");
  expect(state.noop.value).toBe(true);
  await state.submit();
  expect(state.commit).not.toHaveBeenCalled();
});
it("coalesces double submits and reuses the receipt ID after a lost response", async () => {
  const state = start();
  state.previewApi.mockResolvedValue(response("v1"));
  state.commit
    .mockRejectedValueOnce(new TypeError("offline"))
    .mockResolvedValueOnce({ targetId: "B" } as api.OrganizeResult);
  await vi.advanceTimersByTimeAsync(200);
  await Promise.all([state.submit(), state.submit()]);
  expect(state.commit).toHaveBeenCalledTimes(1);
  expect(state.pending.value?.operationId).toBeTruthy();
  await state.submit();
  expect(state.commit.mock.calls[1]?.[0]).toEqual(
    state.commit.mock.calls[0]?.[0],
  );
  expect(state.done).toHaveBeenCalledTimes(1);
});
it("requires a new preview and confirmation after conflict", async () => {
  const state = start();
  state.previewApi
    .mockResolvedValueOnce(response("old"))
    .mockResolvedValueOnce(response("new"));
  state.commit.mockRejectedValueOnce(
    new api.ApiError(409, "changed", "conflict"),
  );
  await vi.advanceTimersByTimeAsync(200);
  await state.submit();
  expect(state.pending.value).toBeUndefined();
  await state.submit();
  state.reload();
  await nextTick();
  await vi.advanceTimersByTimeAsync(200);
  expect(state.preview.value?.previewToken).toBe("new");
  expect(state.commit).toHaveBeenCalledTimes(1);
});

it("requires explicit review if the audience changes during automatic preview", async () => {
  const state = start();
  const snapshot = (s: string) => ({
    ...response(s),
    counts: [{ id: "B", snapshot: s, recipients: 1 } as api.OrganizeCount],
  });
  state.previewApi
    .mockResolvedValueOnce(snapshot("alice"))
    .mockResolvedValue(snapshot("bob"));
  await vi.advanceTimersByTimeAsync(200);
  state.keep.value = true;
  await nextTick();
  await vi.advanceTimersByTimeAsync(200);
  expect(state.conflicts.value).toEqual(["B"]);
  await state.submit();
  expect(state.commit).not.toHaveBeenCalled();
  state.reload();
  await nextTick();
  await vi.advanceTimersByTimeAsync(200);
  expect(state.preview.value?.previewToken).toBe("bob");
});
it("keeps the same operation on a rate-limited retry and ignores extra clicks after success", async () => {
  const state = start();
  state.previewApi.mockResolvedValue(response("one"));
  state.commit
    .mockRejectedValueOnce(new TypeError("lost"))
    .mockRejectedValueOnce(new api.ApiError(429, "retry"))
    .mockResolvedValueOnce({ targetId: "B" } as api.OrganizeResult);
  await vi.advanceTimersByTimeAsync(200);
  await state.submit();
  const job = state.pending.value;
  await state.submit();
  expect(state.pending.value).toBe(job);
  await state.submit();
  await state.submit();
  expect(state.commit).toHaveBeenCalledTimes(3);
  expect(state.done).toHaveBeenCalledTimes(1);
});
