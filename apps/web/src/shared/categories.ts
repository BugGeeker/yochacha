import {
  provide,
  ref,
  onBeforeUnmount,
  type InjectionKey,
  type Ref,
} from "vue";
import { listCategories, type LibraryCategory } from "@yochacha/api-client";
export const presets = [
  { id: "photo", name: "写真", layout: "瀑布流" },
  { id: "comic", name: "漫画", layout: "作品与分卷" },
  { id: "book", name: "画册", layout: "大封面" },
  { id: "periodical", name: "杂志", layout: "按年与期号" },
];
export const categories: InjectionKey<Ref<LibraryCategory[]>> =
  Symbol("categories");
export function provideCategories() {
  const rows = ref<LibraryCategory[]>([]);
  provide(categories, rows);
  const controller = new AbortController();
  onBeforeUnmount(() => controller.abort());
  void listCategories(controller.signal)
    .then((items) => {
      rows.value = items;
    })
    .catch(() => {});
  return (id?: string | null) =>
    rows.value.find((c) => c.id === id)?.presentation ?? id;
}
