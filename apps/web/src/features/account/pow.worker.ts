// LAN HTTP does not always expose SubtleCrypto. Use the same solver on both protocols.
import { sha256 } from "@noble/hashes/sha2.js";
import { hexToBytes } from "@noble/hashes/utils.js";
import type { LoginChallenge } from "@yochacha/api-client";

self.onmessage = ({ data }: MessageEvent<LoginChallenge>) => {
  const { salt, target, limit } = data;
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 1_310_720 ||
    salt.length !== 36 ||
    target.length !== 64
  ) {
    self.postMessage(null);
    return;
  }
  const expected = hexToBytes(target);
  const encoder = new TextEncoder();
  for (let number = 0; number < limit; number++) {
    const digest = sha256(encoder.encode(salt + number));
    if (digest.every((byte, i) => byte === expected[i])) {
      self.postMessage(number);
      return;
    }
  }
  self.postMessage(null);
};
