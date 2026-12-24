import * as Effect from "effect/Effect";
import * as Random from "effect/Random";
import { describe, expect, it } from "vitest";

import { nextUUIDv4 } from "./Uuid.ts";

const sequenceRandom = (values: ReadonlyArray<number>): typeof Random.Random.Service => {
  let index = 0;
  return {
    nextIntUnsafe: () => values[index++ % values.length]!,
    nextDoubleUnsafe: () => 0.5,
  };
};

describe("nextUUIDv4", () => {
  it("matches the byte derivation of the removed Random.nextUUIDv4", () => {
    const values = Array.from({ length: 16 }, (_, index) => index * 17 - 128);
    const uuid = Effect.runSync(
      nextUUIDv4.pipe(Effect.provideService(Random.Random, sequenceRandom(values))),
    );
    // Bytes 0x80 0x91 ... with version nibble 4 at byte 6 and variant 10xx at byte 8.
    expect(uuid).toBe("8091a2b3-c4d5-46f7-8819-2a3b4c5d6e7f");
  });

  it("produces RFC 4122 version 4 ids from the default Random", () => {
    const uuid = Effect.runSync(nextUUIDv4);
    expect(uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
