import sodium from "libsodium-wrappers";
import type { MediaTicket } from "@yochacha/api-client";
export const block = 1 << 20;
const encoder = new TextEncoder();
export function open(
  bytes: Uint8Array,
  key: Uint8Array,
  v: string,
  i: string | number,
) {
  return sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(
    null,
    bytes.subarray(24),
    encoder.encode("v1/" + v + "/" + i),
    bytes.subarray(0, 24),
    key,
  );
}
export function verify(t: MediaTicket, v: string) {
  if (
    t.version !== v ||
    !Number.isSafeInteger(t.size) ||
    t.size < 1 ||
    t.size > 64 * 1024 ** 3 ||
    t.footer.length !== 56 ||
    !Number.isInteger(t.parallel) ||
    t.parallel < 1 ||
    t.parallel > 4 ||
    !Number.isInteger(t.prefetch) ||
    t.prefetch < 1 ||
    t.prefetch > 4 ||
    !Number.isInteger(t.timeout) ||
    t.timeout < 5 ||
    t.timeout > 60 ||
    ![1, 2, 4, 8, 16].includes(t.blocks)
  )
    throw Error();
  const key = sodium.from_base64(t.key);
  try {
    const m = open(Uint8Array.from(t.footer), key, v, "manifest");
    const view = new DataView(m.buffer, m.byteOffset, m.length);
    if (
      m.length !== 16 ||
      view.getBigUint64(0, true) !== BigInt(block) ||
      view.getBigUint64(8, true) !== BigInt(t.size)
    )
      throw Error();
    return key;
  } catch (e) {
    key.fill(0);
    throw e;
  }
}
