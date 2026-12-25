import { shallowRef } from "vue";

export type DiscardTarget =
  | { kind: "batch" | "fnos"; id: string; name: string; all: boolean }
  | { kind: "file" | "cancel"; id: string; name: string }
  | { kind: "upload"; id: string; index: number; count: number };

export function useDiscardReview() {
  const confirming = shallowRef<DiscardTarget>();
  function requestReview(event: MouseEvent, target: DiscardTarget) {
    // WebKit doesn't focus clicked buttons. Give the focus trap a return target.
    if (event.currentTarget instanceof HTMLElement)
      event.currentTarget.focus({ preventScroll: true });
    confirming.value = target;
  }
  return { confirming, requestReview };
}
