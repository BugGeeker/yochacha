import { ref } from "vue";
export function useDisclosure(initial = false) {
  const open = ref(initial);
  return {
    open,
    show: () => {
      open.value = true;
    },
    hide: () => {
      open.value = false;
    },
    toggle: () => {
      open.value = !open.value;
    },
  };
}
