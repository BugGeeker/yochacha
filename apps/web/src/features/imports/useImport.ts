import { locale } from "../../locale";
import { creditResolver, studioInput } from "../../shared/studio";
import { groupFiles, groupCredits, toggleRecognition } from "./folders";
import { inspectFiles, formatCounts } from "./formats";
import {
  ApiError,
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
import { uploadPending } from "./queue";
import { beginImport, abortImport, type Batch } from "@yochacha/api-client";
export function useImport(creator = "", collection = "", studio = "") {
  const studios = ref<Studio[]>([]);
  const recognize = ref(false);
  const batchStudio = ref(studio);
  function assignStudio(name: string) {
    batchStudio.value = name.trim();
    for (const row of folders.value) row.group.studio = batchStudio.value;
  }
  watch(recognize, (enabled) => {
    for (const row of folders.value)
      toggleRecognition(row, creator, batchStudio.value, enabled);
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
          throw Error("未找到可导入的图片或视频");
        }
        const order = new Intl.Collator(locale.value, { numeric: true });
        setEntries(
          files
            .map((file, scanIndex): Entry => ({
              file: { name: file.name, size: file.size },
              folder: file.folder,
              format: file.format,
              kind: file.kind === "image" ? "image" : "video",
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
  const entries = shallowRef<Entry[]>([]);
  const plan = ref(groupFiles([], creator, collection));
  function setEntries(files: Entry[]) {
    plan.value = groupFiles(
      files,
      creator,
      collection,
      plan.value.folders,
      locale.value,
      batchStudio.value,
      recognize.value,
    );
    entries.value = files;
  }
  const folders = computed(() => plan.value.folders);
  function remove(id: string) {
    if (busy.value || request.value) return;
    const remaining = entries.value.filter(
      (e) => plan.value.bySource.get(e.folder)?.id !== id,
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
  const videos = computed(() => entries.value.length - images.value);
  const invalidWidth = computed(() => {
    const w = image.value.maxWidth;
    return (
      !!images.value &&
      w != null &&
      (!Number.isInteger(w) || w < 1 || w > 16384)
    );
  });
  const processing = computed(() => ({
    image: images.value ? image.value : undefined,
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
    if (busy.value || request.value) return;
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
    if (!ready.value || invalidWidth.value) return;
    await run(async () => {
      if (!scan.value && entries.value.length > 5000)
        throw Error("每批最多导入 5000 项，请分批选择");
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
      const target = (folder: string) => {
        const g = plan.value.bySource.get(folder)!.group;
        if (g.mode === "new" && !g.title.trim())
          throw Error("请填写作品集名称");
        return {
          ...destinations.get(g),
          group: g.mode === "new" ? "new:" + g.title.trim() : g.mode,
        };
      };
      if (scan.value) {
        const body = {
          scan: scan.value,
          processing: processing.value,
          destinations: Array.from(plan.value.bySource.keys(), (folder) => ({
            folder,
            ...target(folder),
          })),
          order: entries.value.map((e) => {
            if (!("scanIndex" in e)) throw Error("请求参数无效");
            return e.scanIndex;
          }),
          request: scan.value,
        };
        await startFnosImport({ body }, controller.signal);
        scan.value = "";
        success();
        return;
      }
      const items = entries.value.map(({ file, kind, folder }) => {
        if (
          !file.size ||
          file.size > (kind === "image" ? 128 * 2 ** 20 : 64 * 2 ** 30)
        ) {
          invalidFile.value = file.name;
          throw Error("「{name}」为空或超过大小限制");
        }
        return {
          name: file.name,
          ...target(folder),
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
      await uploadPending(batch.value, entries.value, done, current, signal);
      success();
    });
  }
  function discard(fn: () => void) {
    void run(async () => {
      if (batch.value) await abortImport({ batch: batch.value.id });
      fn();
    });
  }
  async function load() {
    error.value = "";
    try {
      const [status, collections, labels] = await Promise.all([
        getStatus(controller.signal),
        listCollections(controller.signal),
        listStudios(controller.signal),
      ]);
      studios.value = labels.items;
      fnos.value = !!status.fnosImport;
      albums.value = collections.items;
      image.value = status.processing?.image ?? image.value;
      video.value = status.processing?.video ?? video.value;
      ready.value = true;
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
    current,
    request,
    busy,
    error,
    folders,
    remove,
    done,
    unreadable,
    skipped,
  };
}
