import type * as SqlClient from "effect/unstable/sql/SqlClient";
import { describe, expect, it, vi } from "vitest";

/**
 * Review round 3 (finding 5): one host's trouble must not reach the other hosts that share the
 * owner session. A host's own `outcomeUnknown` closed the session for every host (and respawned
 * the owner); a lost host's queued requests each blocked the shared pipe until their timeout.
 */
const REQUEST_ID = new Uint8Array(16).fill(4);
vi.mock("node:crypto", async (importActual) => ({
  ...(await importActual<typeof import("node:crypto")>()),
  randomBytes: () => Buffer.from(REQUEST_ID),
}));

const { createSessionExchange } = await import("./sshOwnerPickerProof.client.session.exchange.ts");
const { isWithdrawnRequest, isUnsentOwnerError, makeSessionQueue } =
  await import("./sshOwnerPickerProof.client.session.queue.ts");

const epoch = new Uint8Array(32).fill(7);
function exchangeWith(multiTarget: boolean) {
  const failClosed = vi.fn();
  const frames = [
    { kind: "grantReply", requestId: REQUEST_ID, grant: new Uint8Array(32).fill(1), error: 0 },
    {
      kind: "reply",
      requestId: REQUEST_ID,
      ownerEpoch: epoch,
      generation: new Uint8Array(32).fill(2),
      outcome: { kind: "error", code: "outcomeUnknown" },
    },
  ];
  const pipe = {
    exchange: vi.fn(async () => frames.shift()),
    close: vi.fn(async () => undefined),
    onLost: () => () => {},
  };
  const exchange = createSessionExchange({
    pipe: pipe as never,
    sql: {} as SqlClient.SqlClient,
    ownerEpoch: epoch,
    states: new Map([["ssh:a", { targetId: "ssh:a", generation: new Uint8Array() }]]),
    failClosed,
    multiTarget,
  });
  return { exchange, failClosed };
}

/** A mutation with no operands (any mutation behaves the same here). */
const create = { kind: "credentialLock" } as never;

describe("one host's trouble stays with that host", () => {
  it("a host's own outcomeUnknown does not close a multi-target session", async () => {
    const multi = exchangeWith(true);
    await expect(
      multi.exchange.run({ targetId: "ssh:a", generation: new Uint8Array() }, create),
    ).rejects.toMatchObject({ code: "outcomeUnknown" });
    expect(multi.failClosed).not.toHaveBeenCalled();
    // A single-target (fixture) session keeps the strict rule.
    const single = exchangeWith(false);
    await expect(
      single.exchange.run({ targetId: "ssh:a", generation: new Uint8Array() }, create),
    ).rejects.toMatchObject({ code: "outcomeUnknown" });
    expect(single.failClosed).toHaveBeenCalledWith("outcomeUnknown");
  });

  it("a reconnecting host's queued requests are taken back; other hosts' stay queued", async () => {
    const queue = makeSessionQueue();
    let release!: () => void;
    const inFlight = queue.run(() => new Promise<void>((resolve) => (release = resolve)), {
      group: "ssh:b",
    });
    const lostHost = [1, 2, 3].map(() =>
      queue.run(async () => "sent", { group: "ssh:a" }).catch((error: unknown) => error),
    );
    const otherHost = queue.run(async () => "b-ran", { group: "ssh:b" });
    expect(queue.withdraw("ssh:a")).toBe(3);
    for (const failure of await Promise.all(lostHost)) {
      expect(isWithdrawnRequest(failure)).toBe(true);
      expect(isUnsentOwnerError(failure)).toBe(true);
    }
    release();
    await inFlight;
    await expect(otherHost).resolves.toBe("b-ran");
  });
});
