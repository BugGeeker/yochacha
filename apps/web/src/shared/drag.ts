// 只标记本次拖动。dragstart 被取消或源节点被移除时，可能收不到 dragend。
// dragover 阶段不能读取数据内容，但可以检查类型。
const internal = "application/x-yochacha-internal";

export function installDragMarker() {
  document.addEventListener(
    "dragstart",
    (event) => {
      event.dataTransfer?.setData(internal, "1");
    },
    true,
  );
}

export function isInternalDrag(data: DataTransfer | null) {
  return !!data?.types.includes(internal);
}
