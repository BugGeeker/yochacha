import { ref, type Ref } from "vue";
import { getShared } from "@yochacha/api-client";
import type { Mode } from "./useGalleryRoute";
export function useShared(mode: Readonly<Ref<Mode>>) {
  const hasShared = ref(false);
  let sharedSeq = 0;
  async function sharedPage() {
    const ticket = ++sharedSeq;
    const data = await getShared({});
    if (!("items" in data)) throw Error("共享列表不可用");
    if (ticket === sharedSeq) hasShared.value = data.items.length > 0;
    return data;
  }
  async function sharedAccess(id?: string) {
    const ticket = ++sharedSeq;
    const data = await getShared({
      query: { summary: true, collectionId: id },
    });
    if (!("hasShared" in data)) throw Error("共享列表不可用");
    if (ticket === sharedSeq) hasShared.value = data.hasShared;
    return data.grant;
  }
  function checkShared() {
    if (mode.value === "shared" || document.hidden) return;
    // 导航检查失败时保留上次结果，不影响当前画廊。
    void sharedAccess().catch(() => {});
  }
  return { hasShared, sharedPage, sharedAccess, checkShared };
}
