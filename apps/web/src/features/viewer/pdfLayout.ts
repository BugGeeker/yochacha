import { ref, watch } from "vue";

export type PdfMode = "single" | "double" | "scroll";
export const zoomSteps = [1, 1.25, 1.5, 2, 3];

function validMode(value: unknown): value is PdfMode {
  return value === "single" || value === "double" || value === "scroll";
}

function read(key: string) {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}

function save(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Reading still works with storage disabled or full.
  }
}

export function usePdfLayout(user: string, file: string) {
  const defaultKey = "pdf-mode/" + user;
  const key = defaultKey + "/" + file;
  // Existing per-document preferences take precedence over the device default.
  const saved = read(key);
  const last = read(defaultKey);
  const override: PdfMode | undefined = validMode(saved?.mode)
    ? saved.mode
    : undefined;
  const mode = ref<PdfMode>(override ?? (validMode(last) ? last : "single"));
  const cover = ref(saved?.cover !== false);
  const zoom = ref<number>(zoomSteps.includes(saved?.zoom) ? saved.zoom : 1);

  // Save before a close/reload. A zoom or resize must not pin an inherited mode.
  watch(
    [mode, cover, zoom],
    ([value, separate, scale], [previous, oldCover, oldZoom]) => {
      // Another tab may have changed other fields since this reader opened.
      const current = read(key);
      if (value !== previous) save(defaultKey, value);
      save(key, {
        mode: value !== previous ? value : current?.mode,
        cover: separate !== oldCover ? separate : current?.cover,
        zoom: scale !== oldZoom ? scale : current?.zoom,
      });
    },
    { flush: "sync" },
  );
  return { mode, cover, zoom };
}
