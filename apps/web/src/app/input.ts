export function installInputMode() {
  document.addEventListener(
    "keydown",
    () => (document.documentElement.dataset.input = "keyboard"),
    true,
  );
  document.addEventListener(
    "pointerdown",
    () => (document.documentElement.dataset.input = "pointer"),
    true,
  );
}
