import { describe, expect, it } from "vitest";
import { remoteAgentPtyHostWide } from "./remoteAgentPtyClient.hostWide.ts";
import { FakeLifecycleConnection } from "./remoteAgentPtyClient.lifecycle.testUtils.ts";

const own = { pid: 44, resourceId: "mine", digest: "ab".repeat(32), epoch: "current" };
const entry = {
  ptyId: own.resourceId,
  requestDigest: Buffer.from(own.digest, "hex"),
  lifecycleManaged: true,
  state: "running",
  pid: 44,
  nextSequence: 4,
  firstRetainedSequence: 1,
  verifiedExit: false,
  launchStatus: "unconfirmed",
};

function fixture(overrides: Partial<typeof entry> = {}, epoch = own.epoch, verifyExit = true) {
  const connection = new FakeLifecycleConnection([
    "terminal.lifecycle",
    "terminal.pty-inventory",
    "terminal.pty",
  ]);
  Object.assign(connection, { agentEpoch: own.epoch });
  let closed = false;
  connection.onSend = (frame) => {
    if (frame.type === "ptyListRequest") {
      connection.deliver({
        type: "ptyListResponse",
        value: {
          requestId: frame.value.requestId,
          accepted: true,
          errorCode: "",
          agentEpoch: epoch,
          snapshotId: "a".repeat(64),
          nextAfterPtyId: "",
          entries: [
            {
              ...entry,
              ...overrides,
              ...(closed && verifyExit ? { state: "closed", verifiedExit: true } : {}),
            },
            { ...entry, ptyId: "peer" },
          ],
        },
      });
    } else if (frame.type === "ptyCloseRequest") {
      closed = true;
      connection.deliver({
        type: "ptyCloseResponse",
        value: { ...frame.value, accepted: true, errorCode: "", errorMessage: "" },
      });
    } else if (frame.type === "ptyCloseAllRequest") {
      connection.deliver({
        type: "ptyCloseAllResponse",
        value: {
          requestId: frame.value.requestId,
          accepted: true,
          errorCode: "",
          errorMessage: "",
          closedCount: 2,
        },
      });
    }
  };
  const control = remoteAgentPtyHostWide(() => connection, [own]);
  return {
    connection,
    control,
    close: () => control.closeOwned([own, own], AbortSignal.timeout(1000)),
  };
}

describe("remote automatic quit", () => {
  it("targets a verified owned PTY once and never sends shared close-all", async () => {
    const { connection, close } = fixture();
    expect(await close()).toEqual({ closed: 1, incomplete: false });
    expect(connection.sentOfType("ptyCloseRequest").map((request) => request.ptyId)).toEqual([
      "mine",
    ]);
    expect(connection.sentOfType("ptyCloseAllRequest")).toHaveLength(0);
    expect(await close()).toEqual({ closed: 0, incomplete: false });
  });
  it.each([
    { requestDigest: Buffer.alloc(32) },
    { lifecycleManaged: false },
    { pid: 0 },
    { pid: 99 },
    { state: "outcome-unknown" },
  ])("fails closed for unverified identity %#", async (override) => {
    const { connection, close } = fixture(override);
    expect(await close()).toEqual({ closed: 0, incomplete: true });
    expect(connection.sent.map((frame) => frame.type)).toEqual(["ptyListRequest"]);
  });
  it.each([true, false])("ignores stale kept epochs, stale first: %s", async (staleFirst) => {
    const { connection, control } = fixture();
    const stale = { ...own, resourceId: "peer", epoch: "older" };
    expect(await control.closeOwned(staleFirst ? [stale, own] : [own, stale])).toEqual({
      closed: 1,
      incomplete: true,
    });
    expect(connection.sentOfType("ptyCloseRequest").map(({ ptyId }) => ptyId)).toEqual(["mine"]);
  });
  it("never dispatches a close beyond an expired quit budget", async () => {
    const { connection, control } = fixture();
    await expect(control.closeOwned([own], AbortSignal.abort())).rejects.toThrow();
    expect(connection.sent).toHaveLength(0);
  });
  it("refuses a stale supervisor epoch", async () => {
    const { connection, close } = fixture({}, "new");
    await expect(close()).rejects.toThrow(/epoch/);
    expect(connection.sent.map((frame) => frame.type)).toEqual(["ptyListRequest"]);
  });
  it("never treats a close ACK as exit evidence", async () => {
    expect(await fixture({}, own.epoch, false).close()).toEqual({ closed: 0, incomplete: true });
  });
});
