import { onBeforeUnmount, ref } from "vue";

export const readingWidths = [
  { width: 640, label: "窄幅" },
  { width: 920, label: "默认" },
  { width: 1200, label: "宽幅" },
] as const;
export type ReadingWidth = (typeof readingWidths)[number]["width"];

export function useReadingWidth(user: string) {
  const key = "yochacha.readingWidth." + user;
  const width = ref<ReadingWidth>(920);
  try {
    const saved = Number(localStorage.getItem(key));
    const choice = readingWidths.find((item) => item.width === saved);
    if (choice) width.value = choice.width;
  } catch {
    // The reader is also usable without persistent storage.
  }
  function selectWidth(value: ReadingWidth) {
    width.value = value;
    try {
      localStorage.setItem(key, String(value));
    } catch {
      // Keep the selection in memory.
    }
  }
  const mobile = window.matchMedia("(max-width: 870px)");
  const desktop = ref(!mobile.matches);
  function update() {
    desktop.value = !mobile.matches;
  }
  mobile.addEventListener("change", update);
  onBeforeUnmount(() => mobile.removeEventListener("change", update));
  return { width, desktop, selectWidth };
}
