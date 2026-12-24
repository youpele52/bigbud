import * as Effect from "effect/Effect";
import * as Random from "effect/Random";

const hexByte = (byte: number) => byte.toString(16).padStart(2, "0");

/**
 * RFC 4122 version 4 UUID drawn from the fiber's `Random` service, so tests that
 * provide a seeded `Random` get stable ids. Effect 4.2 removed `Random.nextUUIDv4`;
 * this keeps its byte derivation, so existing deterministic ids are unchanged.
 */
export const nextUUIDv4: Effect.Effect<string> = Effect.map(
  Effect.service(Random.Random),
  (random) => {
    const bytes: Array<number> = [];
    for (let index = 0; index < 16; index++) {
      bytes.push((random.nextIntUnsafe() >>> 0) & 0xff);
    }
    bytes[6] = (bytes[6]! & 0x0f) | 0x40;
    bytes[8] = (bytes[8]! & 0x3f) | 0x80;
    const hex = bytes.map(hexByte).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  },
);
