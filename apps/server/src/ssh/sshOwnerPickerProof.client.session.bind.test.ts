import { describe, expect, it } from "vitest";

import { markBackgroundSignal } from "./sshOwnerBackground.ts";
import { makeBindTarget } from "./sshOwnerPickerProof.client.session.bind.ts";
import {
  isWithdrawnRequest,
  makeSessionQueue,
} from "./sshOwnerPickerProof.client.session.queue.ts";
import type { PickerProofOperation } from "./sshOwnerPickerProof.codec.ts";

/** Verification review: what a binding hands the gate and the session queue. */
function bindWith(queue = makeSessionQueue()) {
  const gateCalls: Array<{ kind: string; background: boolean }> = [];
  const sent: string[] = [];
  const bind = makeBindTarget({
    states: new Map(),
    connections: {
      run: (
        _targetId: string,
        operation: PickerProofOperation,
        start: (remainingMs: number) => Promise<unknown>,
        _signal?: AbortSignal,
        background = false,
      ) => {
        gateCalls.push({ kind: operation.kind, background });
        return start(60_000);
      },
      reset: () => undefined,
    } as never,
    admit: (start, options) => queue.run(start, options),
    run: (async (_state: unknown, operation: PickerProofOperation) => {
      sent.push(operation.kind);
      return { kind: "connection", value: { state: "connected" } };
    }) as never,
    ownerEpoch: () => new Uint8Array(),
  });
  const bound = (binding: Parameters<typeof bind>[1] = {}) =>
    bind({ targetId: "ssh:box", generation: new Uint8Array() } as never, binding);
  return { bound, gateCalls, sent, queue };
}

describe("automatic work is background on its binding or its signal (item 1)", () => {
  it("a request whose signal is marked background never takes the sign-in prompt", async () => {
    const { bound, gateCalls } = bindWith();
    await bound({ signal: markBackgroundSignal(new AbortController().signal) }).connect();
    await bound({ signal: new AbortController().signal }).connect();
    await bound({ background: true }).connect();
    expect(gateCalls.map((call) => call.background)).toEqual([true, false, true]);
  });
});

describe("a lost host's withdrawal never takes back the user's repair (item 2)", () => {
  it("a queued sign-in or Connect survives the withdrawal; other queued work is taken back", async () => {
    const queue = makeSessionQueue();
    const { bound, sent } = bindWith(queue);
    let release!: () => void;
    // Something else holds the one owner pipe, so the next requests queue behind it.
    const inFlight = queue.run(() => new Promise<void>((resolve) => (release = resolve)));
    const target = bound();
    const connect = target.connect();
    const disconnect = target.disconnect();
    const folders = target
      .listRemoteFolders({ executionTargetId: "ssh:box" })
      .catch((error: unknown) => error);
    // The host starts to reconnect: its waiting (unsent) requests are taken back.
    expect(queue.withdraw("ssh:box")).toBe(1);
    expect(isWithdrawnRequest(await folders)).toBe(true);
    release();
    await inFlight;
    await expect(connect).resolves.toMatchObject({ state: "connected" });
    await expect(disconnect).resolves.toMatchObject({ state: "connected" });
    expect(sent).toEqual(["connect", "disconnect"]);
  });
});
