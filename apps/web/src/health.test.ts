import { expect, it } from "vitest";
import { healthy } from "./app/session/useHealth";
import { useDisclosure } from "@yochacha/hooks";
it("requires an explicit healthy response", () => {
  expect(healthy({ status: "ok" })).toBe(true);
  expect(healthy({})).toBe(false);
  expect(healthy(null)).toBe(false);
  expect(healthy({ status: "offline" })).toBe(false);
});
it("toggles visibility", () => {
  const d = useDisclosure();
  d.show();
  expect(d.open.value).toBe(true);
  d.toggle();
  expect(d.open.value).toBe(false);
});
