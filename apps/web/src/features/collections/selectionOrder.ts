// 放下时以指针越过的未选中作品为边界。选中项按原来的相对顺序成组移动。
export function moveGroup<T extends { id: string }>(
  items: T[],
  selected: ReadonlySet<string>,
  from: number,
  to: number,
) {
  const dragged = items[from];
  if (!dragged || !items[to] || from === to) return items;
  const ids = selected.has(dragged.id) ? selected : new Set([dragged.id]);
  const group = items.filter((item) => ids.has(item.id));
  const rest = items.filter((item) => !ids.has(item.id));
  const boundary = items
    .slice(0, to + Number(to > from))
    .filter((item) => !ids.has(item.id)).length;
  rest.splice(boundary, 0, ...group);
  return rest;
}
export function stepGroup<T extends { id: string }>(
  items: T[],
  selected: ReadonlySet<string>,
  delta: -1 | 1,
) {
  const next = items.slice();
  for (
    let i = delta === 1 ? items.length - 2 : 1;
    i >= 0 && i < items.length;
    i -= delta
  ) {
    const item = next[i],
      neighbor = next[i + delta];
    if (
      item &&
      neighbor &&
      selected.has(item.id) &&
      !selected.has(neighbor.id)
    ) {
      next[i] = neighbor;
      next[i + delta] = item;
    }
  }
  return next;
}
