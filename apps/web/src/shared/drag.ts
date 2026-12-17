// 页面内拖动图片等元素也会触发 dragover/drop，Chromium 还会带上 Files，
// 但这类拖动不应被当作从系统拖入文件来导入。
let pageDrag = false;

if (typeof document !== "undefined") {
  document.addEventListener(
    "dragstart",
    () => {
      pageDrag = true;
    },
    true,
  );
  document.addEventListener(
    "dragend",
    () => {
      pageDrag = false;
    },
    true,
  );
  // 源节点在拖动过程中被移除时 dragend 可能不触发，drop 后兜底清理。
  document.addEventListener(
    "drop",
    () => {
      setTimeout(() => {
        pageDrag = false;
      });
    },
    true,
  );
}

export function isInternalDrag() {
  return pageDrag;
}
