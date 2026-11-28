import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import {
  asSshOwnerBackground,
  isBackgroundSignal,
  markIfBackground,
} from "./sshOwnerBackground.ts";

describe("background owner work rides on the request's signal", () => {
  it("only a background region marks the signal it hands to the owner request", async () => {
    const seen: boolean[] = [];
    const request = Effect.flatMap(
      markIfBackground(async (signal: AbortSignal) => seen.push(isBackgroundSignal(signal))),
      (run) => Effect.promise(run),
    );
    await Effect.runPromise(request);
    await Effect.runPromise(asSshOwnerBackground(request));
    expect(seen).toEqual([false, true]);
    expect(isBackgroundSignal(undefined)).toBe(false);
  });
});
