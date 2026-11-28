import { expect, it, vi } from "vitest";

import type { SshOwnerProductionRegistration } from "../ssh/sshOwnerProductionRegistry.ts";
import { productionGuardedWrite } from "./wsSshOwnerProduction.workspace.guarded.ts";

/** Review round 3 (finding 7): a guarded save bound its target with no caller signal. */
it("binds the guarded save with the caller's signal", async () => {
  const bindings: unknown[] = [];
  const live = {
    handle: {
      ownerEpoch: new Uint8Array(32),
      target: vi.fn((_descriptor: unknown, binding: unknown) => {
        bindings.push(binding);
        return {
          targetId: "ssh:box",
          generation: new Uint8Array(32).fill(1),
          inspectTrust: vi.fn(),
          guardedWriteApply: vi.fn(async () => {
            throw new Error("stop after binding");
          }),
        };
      }),
    },
    descriptorFor: async () => ({ targetId: "ssh:box" }),
  } as unknown as SshOwnerProductionRegistration;
  const journal = {
    claim: vi.fn(async () => {
      throw new Error("stop after binding");
    }),
  };
  const controller = new AbortController();
  await productionGuardedWrite(() => live, journal as never, "ssh:box", "/srv/app")
    .apply({
      relativePath: "a.txt",
      operationId: "op",
      baseSha256: "0".repeat(64),
      contents: new Uint8Array([1]),
      signal: controller.signal,
    })
    .catch(() => undefined);
  expect(bindings).toEqual([{ signal: controller.signal }]);
});
