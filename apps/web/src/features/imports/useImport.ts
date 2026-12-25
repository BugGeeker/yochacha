import { arrange, sourceKey, type Volume, type Work } from "./pdfDraft";
import { message } from "../../shared/format";
import { locale } from "../../locale";
import { creditResolver, studioInput } from "../../shared/studio";
import {
  batchTitle,
  groupFiles,
  groupCredits,
  toggleRecognition,
} from "./folders";
import { inspectFiles, formatCounts } from "./formats";
import {
  ApiError,
  reviewImport,
  scanFnos,
  readFnosScan,
  cancelFnosScan,
  startFnosImport,
  type FnosRef,
  getStatus,
  type ImageSettings,
  type VideoSettings,
  listCreators,
  listStudios,
  type Studio,
  listCollections,
} from "@yochacha/api-client";
import { computed, ref, shallowRef, onUnmounted, watch } from "vue";
import { useAction } from "../../shared/useAction";
import { type Creator, type Summary } from "@yochacha/api-client";
import { readDrop, walk, type Source, type Entry } from "./sources";
import { isInternalDrag } from "../../shared/drag";
import { discardBatch, uploadPending } from "./queue";
import { beginImport, type Batch } from "@yochacha/api-client";
export function useImport(creator = "", collection = "", studio = "") {
  const studios = ref<Studio[]>([]);
  const recognize = ref(false);
  const batchStudio = ref(studio);
  function assignStudio(name: string) {
    batchStudio.value = name.trim();
    for (const row of folders.value) {
      row.group.studio = batchStudio.value;
      if (row.parent) row.parent.group.studio = batchStudio.value;
    }
  }
  watch(recognize, (enabled) => {
    const seen = new Set<string>();
    for (const row of folders.value) {
      const owner = row.parent ?? row;
      if (seen.has(owner.name)) continue;
      seen.add(owner.name);
      toggleRecognition(owner, batchStudio.value, enabled);
    }
  });
  const { run, error, busy } = useAction();
  const invalidFile = ref("");
  const fnos = ref(false),
    scan = ref(""),
    scanning = ref(false);
  let scanRequest: AbortController | undefined;
  function releaseScan() {
    if (scan.value) void cancelFnosScan({ id: scan.value }).catch(() => {});
    scan.value = "";
    unreadable.value = skipped.value = 0;
  }
  function cancelScan() {
    scanRequest?.abort();
  }
  function selectFnos(items: FnosRef[]) {
    if (entries.value.length || !fnos.value) return;
    void run(async () => {
      scanning.value = true;
      scanRequest = new AbortController();
      const signal = scanRequest.signal;
      try {
        const page = await scanFnos({ body: { items } }, signal);
        scan.value = page.id;
        unreadable.value = page.unreadable;
        skipped.value = page.skipped - page.unreadable;
        const files = page.items;
        while (files.length < page.total) {
          const more = await readFnosScan(
            { id: page.id, query: { offset: files.length } },
            signal,
          );
          if (!more.items.length) throw Error("请求未完成");
          files.push(...more.items);
        }
        if (!files.length) {
          releaseScan();
          throw Error("未找到可导入的图片、视频或 PDF");
        }
        const order = new Intl.Collator(locale.value, { numeric: true });
        setEntries(
          files
            .map((file, scanIndex): Entry => ({
              file: { name: file.name, size: file.size },
              folder: file.folder,
              format: file.format,
              kind:
                file.kind === "pdf"
                  ? "pdf"
                  : file.kind === "image"
                    ? "image"
                    : "video",
              scanIndex,
            }))
            .sort(
              (a, b) =>
                order.compare(a.file.name, b.file.name) ||
                order.compare(a.folder, b.folder),
            ),
        );
      } catch (e) {
        releaseScan();
        if (!signal.aborted) throw e;
      } finally {
        scanning.value = false;
      }
    });
  }
  const works = ref<Work[]>([]);
  const confirmed = ref(false);
  const entries = shallowRef<Entry[]>([]);
  let cleanTitles = true;
  const plan = ref(groupFiles([], creator, collection));
  function setEntries(files: Entry[], toggle?: string) {
    // A gallery drop can arrive before the system preferences.
    if (!ready.value) {
      entries.value = files;
      return;
    }
    const next = groupFiles(
      files.filter((e) => e.kind !== "pdf"),
      creator,
      collection,
      plan.value.folders,
      locale.value,
      batchStudio.value,
      recognize.value,
      toggle,
      cleanTitles,
    );
    // A split or rejoin can retire a row selected in the PDF editor.
    // Keep that explicit choice linked to the surviving source.
    if (toggle) {
      const before = plan.value.bySource.get(toggle);
      const after = next.bySource.get(toggle);
      if (
        before &&
        after &&
        !next.folders.some((row) => row.id === before.id)
      ) {
        for (const work of works.value) {
          if (work.mode === "folder:" + before.id)
            work.mode = "folder:" + after.id;
        }
      }
    }
    plan.value = next;
    works.value = arrange(
      files,
      plan.value.folders,
      albums.value,
      collection,
      works.value,
    );
    entries.value = files;
    confirmed.value = false;
  }
  const folders = computed(() => plan.value.folders);
  // Only folders actually receiving a PDF can set an album category.
  const pdfFolders = computed(
    () =>
      new Set(
        works.value.flatMap(({ mode }) =>
          mode.startsWith("folder:") ? [mode.slice("folder:".length)] : [],
        ),
      ),
  );
  watch(pdfFolders, (ids) => {
    for (const folder of folders.value) {
      if (!ids.has(folder.id)) delete folder.group.category;
    }
  });
  function removePdf(v: Volume) {
    if (busy.value || request.value) return;
    const w = works.value.find((w) => w.items.includes(v));
    if (w) {
      w.items = w.items.filter((item) => item !== v);
      if (!w.items.length) works.value = works.value.filter((row) => row !== w);
      else if (w.cover === v.id) w.cover = w.items[0]!.id;
    }
    setEntries(
      entries.value.filter((e) => sourceKey(e) !== sourceKey(v.entry)),
    );
    if (!entries.value.length) releaseScan();
  }
  function toggleFolder(path: string) {
    if (!busy.value && !request.value) setEntries(entries.value, path);
  }
  function remove(id: string) {
    if (busy.value || request.value) return;
    const remaining = entries.value.filter(
      (e) => e.kind === "pdf" || plan.value.bySource.get(e.folder)?.id !== id,
    );
    setEntries(remaining);
    if (!remaining.length) releaseScan();
  }
  const albums = ref<Summary[]>([]),
    creators = ref<Creator[]>([]);
  const batch = ref<Batch>(),
    current = ref(""),
    request = ref(""),
    unreadable = ref(0),
    skipped = ref(0);
  const controller = new AbortController();
  const image = ref<ImageSettings>({ format: "original" });
  const video = ref<VideoSettings>({
    format: "original",
    resolution: null,
    quality: null,
  });
  const ready = ref(false);
  const images = computed(
    () => entries.value.filter((e) => e.kind === "image").length,
  );
  const videos = computed(
    () => entries.value.filter((e) => e.kind === "video").length,
  );
  const folderFor = (w: Work) =>
    folders.value.find((f) => w.mode === "folder:" + f.id);
  const targets = computed(() => [
    ...folders.value.map((f) => f.group.mode),
    ...works.value.map((w) => folderFor(w)?.group.mode ?? w.mode),
  ]);
  const reviewing = ref(false);
  const originalAudience = new Map<string, string>();
  const detached = ref(new Set<string>());
  const affected = computed(() =>
    albums.value.filter(
      (a) =>
        targets.value.includes("existing:" + a.id) &&
        !detached.value.has(a.id) &&
        (!reviewing.value ||
          (a.audience ?? "") !== (originalAudience.get(a.id) ?? "")),
    ),
  );
  const shared = computed(() => affected.value.filter((a) => a.recipients));
  watch(
    targets,
    () => {
      confirmed.value = false;
    },
    { flush: "sync" },
  );
  function keepPrivate() {
    if (reviewing.value) {
      for (const a of shared.value) detached.value.add(a.id);
      confirmed.value = false;
      return;
    }
    const affected = new Set(shared.value.map((a) => "existing:" + a.id));
    for (const w of works.value)
      if (affected.has(w.mode)) {
        w.mode = w.items.length > 1 ? "new" : "";
        w.edited = true;
      }
    for (const f of folders.value)
      if (affected.has(f.group.mode)) f.group.mode = "";
  }
  const invalidWidth = computed(() => {
    const w = image.value.maxWidth;
    return (
      !!images.value &&
      w != null &&
      (!Number.isInteger(w) || w < 1 || w > 16384)
    );
  });
  const processing = computed(() => ({
    image: images.value
      ? {
          ...image.value,
          avifMode:
            image.value.format === "avif" && image.value.maxWidth == null
              ? image.value.avifMode
              : undefined,
        }
      : undefined,
    video: videos.value
      ? video.value.format === "original"
        ? { format: "original" as const }
        : video.value
      : undefined,
  }));
  // 批次创建后列表固定，串行上传只需记录已确认的连续项数。
  const done = ref(0);
  const imageTypes = computed(() => formatCounts(entries.value, "image"));
  const videoTypes = computed(() => formatCounts(entries.value, "video"));
  async function add(sources: Source[]) {
    const order = new Intl.Collator(locale.value, { numeric: true });
    const detected = await inspectFiles(sources, controller.signal);
    skipped.value += sources.length - detected.length;
    if (entries.value.length + detected.length > 5000)
      throw Error("每批最多导入 5000 项，请分批选择");
    setEntries(
      entries.value.concat(
        detected.sort(
          (a, b) =>
            order.compare(a.file.name, b.file.name) ||
            order.compare(a.folder, b.folder),
        ),
      ),
    );
  }
  function fromFiles(files: File[]) {
    return files.map((file) => ({
      file,
      folder: file.webkitRelativePath.split("/").slice(0, -1).join("/"),
    }));
  }
  function choose(e: Event) {
    const input = e.target as HTMLInputElement;
    const sources = fromFiles(Array.from(input.files ?? []));
    void run(() => add(sources));
    input.value = "";
  }
  function drop(dt: DataTransfer) {
    if (isInternalDrag(dt) || busy.value || request.value) return;
    const { entries, files } = readDrop(dt);
    accept(entries, files);
  }
  function accept(roots: FileSystemEntry[], files: File[]) {
    void run(async () => {
      if (scan.value) return;
      if (!roots.length) return add(fromFiles(files));
      const sources: Source[] = [];
      for (const entry of roots) sources.push(...(await walk(entry)));
      await add(sources);
    });
  }
  async function send(success: () => void) {
    if (
      !ready.value ||
      invalidWidth.value ||
      (shared.value.length && !confirmed.value)
    )
      return;
    await run(async () => {
      if (!scan.value && entries.value.length > 5000)
        throw Error("每批最多导入 5000 项，请分批选择");
      const title = batchTitle(entries.value, locale.value);
      const credits = creditResolver(creators.value);
      const destinations = new Map(
        folders.value.map(({ group: g }) => {
          const issue = Number(g.issue);
          if (
            g.mode === "new" &&
            g.issue &&
            (!/^\d+$/.test(g.issue) ||
              !Number.isInteger(issue) ||
              issue < 1 ||
              issue > 4294967295)
          )
            throw Error("期号应为正整数");
          return [
            g,
            g.mode === "new"
              ? {
                  creators: credits(groupCredits(g)),
                  ...(g.studio.trim()
                    ? studioInput(g.studio, studios.value)
                    : {}),
                  ...(issue ? { issue } : {}),
                }
              : {},
          ];
        }),
      );
      const audience = (mode: string) =>
        mode.startsWith("existing:")
          ? (albums.value.find((a) => "existing:" + a.id === mode)?.audience ??
            "")
          : undefined;
      const destination = (g: (typeof folders.value)[number]["group"]) => {
        if (g.mode === "new" && !g.title.trim())
          throw Error("请填写作品集名称");
        return {
          ...destinations.get(g),
          catalog: {
            albumCategory: g.mode === "new" ? g.category : undefined,
            key: g.mode === "new" ? g.splitKey : undefined,
            audience: audience(g.mode),
          },
          group: g.mode === "new" ? "new:" + g.title.trim() : g.mode,
        };
      };
      const target = (folder: string) =>
        destination(plan.value.bySource.get(folder)!.group);
      const pdfs = works.value.flatMap((w) => {
        const folder = folderFor(w);
        if (w.mode === "new" && !w.title.trim())
          throw Error("请填写作品集名称");
        const mixed = folder ? destination(folder.group) : undefined;
        const group =
          mixed?.group ??
          (w.mode === "new"
            ? "new:" + w.title.trim()
            : w.mode.startsWith("folder:")
              ? ""
              : w.mode);
        return w.items.map((v) => ({
          entry: v.entry,
          destination: {
            ...mixed,
            group,
            catalog: {
              ...mixed?.catalog,
              title: v.title.trim(),
              author: v.author.trim() || undefined,
              category: v.category || undefined,
              edition: v.edition || undefined,
              publicationYear: v.year || undefined,
              ...(w.mode === "new"
                ? {
                    albumCategory: w.category || undefined,
                    key: w.id,
                    manual: w.manual,
                    cover: v.id === w.cover,
                  }
                : {}),
              audience: audience(group),
            },
          },
        }));
      });
      const original = entries.value.filter((e) => e.kind !== "pdf");
      const ordered = [...original, ...pdfs.map((p) => p.entry)];
      if (scan.value) {
        const body = {
          scan: scan.value,
          processing: processing.value,
          ...(title ? { title } : {}),
          destinations: [
            ...Array.from(plan.value.bySource.keys(), (folder) => ({
              folder,
              ...target(folder),
            })),
            ...pdfs.map(({ entry, destination }) => ({
              folder: entry.folder,
              index: "scanIndex" in entry ? entry.scanIndex : undefined,
              ...destination,
            })),
          ],
          order: ordered.map((e) => {
            if (!("scanIndex" in e)) throw Error("请求参数无效");
            return e.scanIndex;
          }),
          request: scan.value,
        };
        try {
          await startFnosImport({ body }, controller.signal);
        } catch (e) {
          if (e instanceof ApiError && e.status === 507)
            throw Error("空间不足，请少选文件或释放空间。");
          throw e;
        }
        scan.value = "";
        success();
        return;
      }
      const items = ordered.map(({ file, kind, folder }, i) => {
        if (
          !file.size ||
          file.size >
            (kind === "pdf"
              ? 512 * 2 ** 20
              : kind === "image"
                ? 128 * 2 ** 20
                : 64 * 2 ** 30)
        ) {
          invalidFile.value = file.name;
          throw Error("「{name}」为空或超过大小限制");
        }
        return {
          name: file.name,
          path: folder ? folder + "/" + file.name : file.name,
          ...(kind === "pdf"
            ? pdfs[i - original.length]!.destination
            : target(folder)),
          kind,
        };
      });
      request.value ||=
        crypto.randomUUID?.() ??
        crypto.getRandomValues(new Uint32Array(4)).join("-");
      const signal = controller.signal;
      try {
        batch.value ??= await beginImport(
          {
            body: {
              request: request.value,
              processing: processing.value,
              ...(title ? { title } : {}),
              items,
            },
          },
          signal,
        );
      } catch (e) {
        // A rejected draft can be edited. Keep the request id on a lost response.
        if (e instanceof ApiError && [400, 404, 413, 422].includes(e.status))
          request.value = "";
        throw e;
      }
      try {
        if (reviewing.value) {
          await reviewImport(
            {
              batch: batch.value.id,
              body: {
                confirmed: Object.fromEntries(
                  affected.value.map((a) => [a.id, a.audience ?? ""]),
                ),
                private: [...detached.value],
              },
            },
            signal,
          );
        } else {
          await uploadPending(batch.value, ordered, done, current, signal);
        }
      } catch (e) {
        if (
          e instanceof ApiError &&
          e.status === 409 &&
          message(e) === "共享范围已变化，请重新确认"
        ) {
          if (!reviewing.value) {
            for (const a of albums.value)
              originalAudience.set(a.id, a.audience ?? "");
          }
          reviewing.value = true;
          confirmed.value = false;
          ready.value = false;
          await load();
        }
        throw e;
      }
      success();
    });
  }
  function discard(fn: () => void) {
    void run(async () => {
      if (batch.value) await discardBatch(batch.value.id);
      fn();
    });
  }
  async function load() {
    error.value = "";
    try {
      if (reviewing.value) {
        // The uploaded manifest is frozen. Refresh only the changed audiences.
        albums.value = (await listCollections(controller.signal)).items;
        ready.value = true;
        return;
      }
      const [status, collections, labels] = await Promise.all([
        getStatus(controller.signal),
        listCollections(controller.signal),
        listStudios(controller.signal),
      ]);
      studios.value = labels.items;
      fnos.value = !!status.fnosImport;
      albums.value = collections.items;
      cleanTitles = status.cleanImportTitles ?? true;
      image.value = status.processing?.image ?? image.value;
      video.value = status.processing?.video ?? video.value;
      ready.value = true;
      if (entries.value.length) setEntries(entries.value);
    } catch {
      error.value = "无法读取导入设置，请重试";
    }
  }
  const stop = watch(
    () => folders.value.some(({ group }) => group.mode === "new"),
    async (needed) => {
      if (!needed) return;
      stop();
      try {
        creators.value = (await listCreators({}, controller.signal)).items;
      } catch {
        if (!controller.signal.aborted)
          error.value = "暂时无法获取创作者列表，仍可直接输入姓名";
      }
    },
  );
  void load();
  onUnmounted(() => {
    controller.abort();
    cancelScan();
    releaseScan();
  });
  return {
    fnos,
    works,
    pdfFolders,
    removePdf,
    reviewing,
    confirmed,
    shared,
    keepPrivate,
    scan,
    scanning,
    selectFnos,
    cancelScan,
    processing,
    studios,
    recognize,
    assignStudio,
    imageTypes,
    videoTypes,
    image,
    video,
    images,
    videos,
    ready,
    invalidWidth,
    invalidFile,
    load,
    accept,
    entries,
    albums,
    creators,
    choose,
    drop,
    send,
    discard,
    hasBatch: computed(() => !!batch.value),
    current,
    request,
    busy,
    error,
    folders,
    toggleFolder,
    remove,
    done,
    unreadable,
    skipped,
  };
}
