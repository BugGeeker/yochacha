import { ref, watch } from "vue";

const key = "yochacha.imagesHidden";
function preference() {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}
export const imagesHidden = ref(preference());
function apply(hidden: boolean) {
  if (typeof document === "undefined") return;
  document.documentElement.classList.toggle("images-hidden", hidden);
}
watch(
  imagesHidden,
  (hidden) => {
    apply(hidden);
    try {
      localStorage.setItem(key, hidden ? "1" : "0");
    } catch {
      /* Keep the choice for this session. */
    }
  },
  { flush: "sync" },
);
apply(imagesHidden.value);
export function toggleImagesHidden() {
  imagesHidden.value = !imagesHidden.value;
}
