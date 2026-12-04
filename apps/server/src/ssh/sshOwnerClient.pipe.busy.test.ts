import { PassThrough } from "node:stream";

import { describe, expect, it, vi } from "vitest";

import { makeSshOwnerClientPipe } from "./sshOwnerClient.pipe.ts";
import { setSshOwnerDiagnosticSink } from "./sshOwnerDiagnostics.ts";

describe("picker proof pipe overlap", () => {
  it("refuses an overlapping exchange as operationDenied without closing the owner", async () => {
    const toOwner = new PassThrough();
    const fromOwner = new PassThrough();
    const stop = vi.fn(async () => undefined);
    const pipe = makeSshOwnerClientPipe(toOwner, fromOwner, stop);
    const first = pipe.exchange(Uint8Array.of(1), 60_000);
    first.catch(() => undefined);
    // Before the fix this was `ownerUnavailable`, which the session treated as a lost
    // owner: it closed the launch pipes and the owner exited.
    await expect(pipe.exchange(Uint8Array.of(2))).rejects.toMatchObject({
      code: "operationDenied",
    });
    expect(pipe.failed()).toBe(false);
    expect(stop).not.toHaveBeenCalled();
    pipe.retire();
    await expect(first).rejects.toMatchObject({ code: "ownerUnavailable" });
  });

  it("reports value-free pipe-loss context and request write completion", async () => {
    const diagnostics: unknown[] = [];
    const unset = setSshOwnerDiagnosticSink((diagnostic) => diagnostics.push(diagnostic));
    const toOwner = new PassThrough();
    const fromOwner = new PassThrough();
    const pipe = makeSshOwnerClientPipe(toOwner, fromOwner, async () => undefined);
    const pending = pipe.exchange(Uint8Array.of(1), 60_000);
    pending.catch(() => undefined);

    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      fromOwner.end();
      await expect(pending).rejects.toMatchObject({ code: "ownerUnavailable" });
      expect(diagnostics).toContainEqual({
        kind: "pipeLost",
        connectionId: pipe.diagnosticId,
        reason: "outputEnd",
        requestPending: true,
        requestWriteCallbackCompleted: true,
      });
    } finally {
      unset();
    }
  });
});
