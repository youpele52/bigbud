import { afterEach, describe, expect, it, vi } from "vitest";

import type { PickerProofProductionProviderClient } from "./sshOwnerPickerProof.client.productionProvider.ts";
import type { ProviderLeaseScope } from "./sshOwnerPickerProof.codec.providerLease.ts";
import {
  gateSessionProviderClient,
  runExclusiveProviderProbe,
  SESSION_HOLD_MS,
} from "./sshOwnerProductionProviderGate.ts";

const scope: ProviderLeaseScope = {
  provider: "codex",
  threadId: "t",
  sessionEpoch: 1,
  cwd: "/srv",
};
const lease = new Uint8Array(32);
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((ok, fail) => ((resolve = ok), (reject = fail)));
  return { promise, resolve, reject };
}

function fakeClient(events: string[], code = 0) {
  const open = deferred<never>();
  const client = {
    probeProvider: vi.fn(async () => {
      events.push("session-probe");
      return { code, stdout: "codex-cli 1.0.0", stderr: "" };
    }),
    openProviderLease: vi.fn(async () => {
      events.push("session-open");
      return open.promise;
    }),
    providerLeaseStatus: vi.fn(),
    closeProviderLease: vi.fn(),
  } as unknown as PickerProofProductionProviderClient;
  return { client, open };
}

afterEach(() => vi.useRealTimers());

describe("provider probe gate", () => {
  it("runs the dialog probe only after a session's probe-then-open settles", async () => {
    const events: string[] = [];
    const { client, open } = fakeClient(events);
    const session = gateSessionProviderClient(client, "ssh:a");
    await session.probeProvider(scope);
    const dialog = runExclusiveProviderProbe("ssh:a", async () => events.push("dialog"));
    await flush();
    expect(events).toEqual(["session-probe"]);
    const opening = session.openProviderLease(lease, scope).catch(() => undefined);
    await flush();
    expect(events).toEqual(["session-probe", "session-open"]);
    open.reject(new Error("settled either way"));
    await opening;
    await dialog;
    expect(events).toEqual(["session-probe", "session-open", "dialog"]);
  });

  it("holds new session probes until the dialog probe finishes", async () => {
    const events: string[] = [];
    const { client } = fakeClient(events);
    const session = gateSessionProviderClient(client, "ssh:b");
    const gate = deferred<void>();
    const dialog = runExclusiveProviderProbe("ssh:b", async () => {
      events.push("dialog-start");
      await gate.promise;
      events.push("dialog-end");
    });
    await flush();
    const probing = session.probeProvider(scope);
    await flush();
    expect(events).toEqual(["dialog-start"]);
    gate.resolve();
    await dialog;
    await probing;
    expect(events).toEqual(["dialog-start", "dialog-end", "session-probe"]);
  });

  it("releases at once when the session probe fails, and sessions never wait for each other", async () => {
    const events: string[] = [];
    const failing = gateSessionProviderClient(fakeClient(events, 2).client, "ssh:c");
    await failing.probeProvider(scope);
    await runExclusiveProviderProbe("ssh:c", async () => events.push("dialog"));
    expect(events).toEqual(["session-probe", "dialog"]);

    const first = gateSessionProviderClient(fakeClient(events).client, "ssh:d");
    const second = gateSessionProviderClient(fakeClient(events).client, "ssh:d");
    await first.probeProvider(scope);
    await expect(second.probeProvider(scope)).resolves.toMatchObject({ code: 0 });
  });

  it("frees an aborted start (probe without open) after the hold bound", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const events: string[] = [];
    const session = gateSessionProviderClient(fakeClient(events).client, "ssh:e");
    await session.probeProvider(scope);
    const dialog = runExclusiveProviderProbe("ssh:e", async () => events.push("dialog"));
    await vi.advanceTimersByTimeAsync(SESSION_HOLD_MS - 1);
    expect(events).toEqual(["session-probe"]);
    await vi.advanceTimersByTimeAsync(1);
    await dialog;
    expect(events).toEqual(["session-probe", "dialog"]);
  });

  it("keeps targets independent", async () => {
    const events: string[] = [];
    const session = gateSessionProviderClient(fakeClient(events).client, "ssh:f");
    await session.probeProvider(scope);
    await runExclusiveProviderProbe("ssh:g", async () => events.push("other-target"));
    expect(events).toEqual(["session-probe", "other-target"]);
  });

  it("a session probe that waited on a finished dialog probe holds the next dialog probe off", async () => {
    // Review finding: A ends and drops the gate; the waiting session probe S then took its hold
    // on the dropped object, so a new dialog probe B ran between S's probe and S's open.
    const events: string[] = [];
    const { client, open } = fakeClient(events);
    const session = gateSessionProviderClient(client, "ssh:order");
    const releaseA = deferred<void>();
    const dialogA = runExclusiveProviderProbe("ssh:order", async () => {
      events.push("dialog-a");
      await releaseA.promise;
    });
    await flush();
    const probing = session.probeProvider(scope);
    await flush();
    releaseA.resolve();
    await dialogA;
    const dialogB = runExclusiveProviderProbe("ssh:order", async () => events.push("dialog-b"));
    await probing;
    await flush();
    expect(events).toEqual(["dialog-a", "session-probe"]);
    const opening = session.openProviderLease(lease, scope).catch(() => undefined);
    await flush();
    expect(events).toEqual(["dialog-a", "session-probe", "session-open"]);
    open.reject(new Error("settled either way"));
    await opening;
    await dialogB;
    expect(events).toEqual(["dialog-a", "session-probe", "session-open", "dialog-b"]);
  });
});
