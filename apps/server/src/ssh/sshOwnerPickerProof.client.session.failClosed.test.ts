import type * as SqlClient from "effect/unstable/sql/SqlClient";
import { describe, expect, it, vi } from "vitest";

import { PickerProofOwnerError } from "./sshOwnerPickerProof.codec.wire.ts";

/**
 * A session that fail-closes (the exchange closes it on `outcomeUnknown` for a mutation, a
 * storage failure or a protocol error) must report a lost owner, so the boot layer respawns
 * or re-attaches one. Found live on a Linux VM: a file create in flight when the host dropped
 * closed the session, the owner exited, nothing respawned, and every host stayed unavailable.
 */
vi.mock("./sshOwnerPickerProof.client.hello.ts", () => ({
  acceptPickerProofHello: () => ({
    ownerEpoch: new Uint8Array(32).fill(7),
    generation: new Uint8Array(),
    multiTarget: true,
    aliasDescriptor: undefined,
    reconciliation: undefined,
  }),
}));

vi.mock("./sshOwnerPickerProof.client.session.exchange.ts", async (importActual) => {
  const actual =
    await importActual<typeof import("./sshOwnerPickerProof.client.session.exchange.ts")>();
  return {
    ...actual,
    createSessionExchange: (input: { failClosed: (reason: string) => void }) => ({
      hydrate: async () => {
        throw new Error("unused");
      },
      run: async () => {
        input.failClosed("outcomeUnknown");
        throw new PickerProofOwnerError("outcomeUnknown");
      },
    }),
  };
});

const { openPickerProofSession } = await import("./sshOwnerPickerProof.client.session.ts");

async function open() {
  const pipe = {
    exchange: vi.fn(async () => {
      throw new Error("unused");
    }),
    close: vi.fn(async () => undefined),
    onLost: () => () => {},
  };
  const { owner: session } = await openPickerProofSession(
    pipe,
    { sql: {} as SqlClient.SqlClient, major: 1, profileBinding: new Uint8Array(32) },
    async () => ({ kind: "helloAccepted" }) as never,
  );
  return { session, pipe };
}

describe("owner session fail-close", () => {
  it("reports the owner lost once, and at once to a later subscriber", async () => {
    const { session, pipe } = await open();
    const lost = vi.fn();
    session.onLost(lost);
    await expect(session.listTrustedTargets!()).rejects.toMatchObject({ code: "outcomeUnknown" });
    expect(lost).toHaveBeenCalledTimes(1);
    expect(pipe.close).toHaveBeenCalled();
    const late = vi.fn();
    session.onLost(late);
    expect(late).toHaveBeenCalledTimes(1);
    // Nothing is admitted afterwards, and the loss is not reported again.
    await expect(session.listTrustedTargets!()).rejects.toMatchObject({ code: "ownerUnavailable" });
    expect(lost).toHaveBeenCalledTimes(1);
  });

  it("a deliberate close is not a loss", async () => {
    const { session } = await open();
    const lost = vi.fn();
    session.onLost(lost);
    await session.close();
    expect(lost).not.toHaveBeenCalled();
  });
});
