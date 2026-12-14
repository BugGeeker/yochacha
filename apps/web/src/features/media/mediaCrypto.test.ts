import { test, expect } from "vitest";
import sodium from "libsodium-wrappers";
import { block, open, verify } from "./mediaCrypto";
import type { MediaTicket } from "@yochacha/api-client";

test("文件块严格绑定密钥、版本和绝对块序号，拒绝截断及错误清单", async () => {
  await sodium.ready;
  const key = sodium.randombytes_buf(32);
  const v = crypto.randomUUID();
  function seal(bytes: Uint8Array, index: string) {
    const nonce = sodium.randombytes_buf(24);
    const data = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
      bytes,
      new TextEncoder().encode("v1/" + v + "/" + index),
      null,
      nonce,
      key,
    );
    return new Uint8Array([...nonce, ...data]);
  }
  const bytes = sodium.randombytes_buf(128);
  const cipher = seal(bytes, "7");
  expect(open(cipher, key, v, 7)).toEqual(bytes);
  expect(() => open(cipher, key, v, 8)).toThrow();
  expect(() => open(cipher, key, crypto.randomUUID(), 7)).toThrow();
  expect(() => open(cipher, sodium.randombytes_buf(32), v, 7)).toThrow();
  expect(() => open(cipher.slice(1), key, v, 7)).toThrow();
  const m = new Uint8Array(16),
    view = new DataView(m.buffer);
  view.setBigUint64(0, BigInt(block), true);
  view.setBigUint64(8, BigInt(64 * 1024 ** 3), true);
  const ticket: MediaTicket = {
    version: v,
    blocks: 1,
    size: 64 * 1024 ** 3,
    parallel: 3,
    prefetch: 2,
    timeout: 15,
    ttl: 60,
    mime: "video/mp4",
    key: sodium.to_base64(key),
    footer: Array.from(seal(m, "manifest")),
    fallback: false,
    urls: [],
    start: 0,
  };
  expect(verify(ticket, v)).toEqual(key);
  expect(() => verify({ ...ticket, size: 1 }, v)).toThrow();
  expect(() => verify({ ...ticket, version: "other" }, "other")).toThrow();
  expect(() =>
    verify({ ...ticket, footer: Array.from(seal(m, "0")) }, v),
  ).toThrow();
  expect(() =>
    verify({ ...ticket, footer: ticket.footer.slice(0, 55) }, v),
  ).toThrow();
});
