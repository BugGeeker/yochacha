import { ref } from "vue";
import type { Status } from "@yochacha/api-client";

export type SkinTone = NonNullable<Status["skinTone"]>;
export const skinTones = {
  off: "不启用",
  natural: "自然红润",
  peach: "蜜桃粉润",
  sakura: "樱花粉嫩",
} satisfies Record<SkinTone, string>;
export const skinTone = ref<SkinTone>("off");
export const skinToneError = ref(false);
let account: string | undefined;
let saved: SkinTone = "off";
let version = 0;
let saving = false;

export function toneVersion() {
  return version;
}

// A status read in flight before a save must not overwrite the user's selection.
export function applySkinTone(status?: Status, at = version) {
  const id = status?.user?.step === "ready" ? status.user.id : undefined;
  if (id === account && (saving || at !== version)) return;
  version++;
  account = id;
  saving = false;
  skinToneError.value = false;
  saved = skinTone.value = id ? (status?.skinTone ?? "off") : "off";
}

export async function chooseSkinTone(value: SkinTone) {
  if (!account) return;
  skinTone.value = value;
  skinToneError.value = false;
  if (saving) return;
  saving = true;
  const ticket = ++version;
  try {
    const { setSkinTone } = await import("./features/account/language");
    // Coalesce rapid changes and serialize writes within the same session.
    while (ticket === version && saved !== skinTone.value) {
      const selected = skinTone.value;
      await setSkinTone({ body: { skinTone: selected } });
      if (ticket === version) saved = selected;
    }
  } catch {
    if (ticket === version) {
      skinTone.value = saved;
      skinToneError.value = true;
    }
  } finally {
    if (ticket === version) {
      version++;
      saving = false;
    }
  }
}
