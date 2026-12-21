import { ThreadId } from "@bigbud/contracts";
import { Effect, Option } from "effect";
import { describe, expect, it } from "vitest";

import type { ProviderAdapterRegistryShape } from "../Services/ProviderAdapterRegistry.ts";
import type { ProviderSessionDirectoryShape } from "../Services/ProviderSessionDirectory.ts";
import { makeDeleteNativeSession } from "./ProviderService.nativeSession.ts";

const threadId = ThreadId.make("thread-1");
const resumeCursor = { schemaVersion: 1, sessionId: "native" };

function setup(input: { binding: unknown; adapterFails?: boolean }) {
  const calls: Array<unknown> = [];
  const directory = {
    getBinding: () => Effect.succeed(Option.fromNullishOr(input.binding)),
  } as unknown as ProviderSessionDirectoryShape;
  const registry = {
    getByProvider: () =>
      Effect.succeed({
        deleteNativeSession: (call: unknown) =>
          input.adapterFails ? Effect.die("boom") : Effect.sync(() => calls.push(call)),
      }),
  } as unknown as ProviderAdapterRegistryShape;
  return { calls, run: makeDeleteNativeSession(registry, directory)({ threadId }) };
}

describe("ProviderService deleteNativeSession", () => {
  it("passes the persisted resume cursor to the adapter", async () => {
    const { calls, run } = setup({ binding: { threadId, provider: "antigravity", resumeCursor } });
    await Effect.runPromise(run);
    expect(calls).toEqual([{ threadId, resumeCursor }]);
  });

  it("does nothing without a resume cursor", async () => {
    const { calls, run } = setup({ binding: { threadId, provider: "antigravity" } });
    await Effect.runPromise(run);
    expect(calls).toEqual([]);
  });

  it("never fails when the adapter fails", async () => {
    const { run } = setup({
      binding: { threadId, provider: "antigravity", resumeCursor },
      adapterFails: true,
    });
    await expect(Effect.runPromise(run)).resolves.toBeUndefined();
  });
});
