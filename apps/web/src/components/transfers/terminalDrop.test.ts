import { afterEach, expect, it, vi } from "vitest";
import * as Schema from "effect/Schema";
import { TransferStartInput } from "@bigbud/contracts/transfer/transfer.rpc.ts";
import { transferTerminalDrop } from "./terminalDrop";

const mocks = vi.hoisted(() => ({ start: vi.fn(), list: vi.fn(), subscribe: vi.fn() }));
vi.mock("../../rpc/wsRpcClient", () => ({ getWsRpcClient: () => ({ transfers: mocks }) }));
vi.mock("../ui/toast", () => ({ toastManager: { add: vi.fn() } }));
afterEach(() => vi.unstubAllGlobals());

it("uses a schema-valid registered workspace root for terminal drops and returns only the published paths", async () => {
  const targetId = "ssh:example";
  const grant = {
    operation: "upload",
    direction: "upload",
    canonicalLocalPath: "/tmp/input",
    targetId,
    expiryUnixMs: 1800000000000,
    nonce128: "a".repeat(32),
    mac: "b".repeat(64),
  };
  const transferId = "c".repeat(32);
  vi.stubGlobal("window", { desktopBridge: { transferGrantDroppedSources: async () => [grant] } });
  mocks.start.mockImplementation(async (input) => {
    Schema.decodeUnknownSync(TransferStartInput)(input);
    return transferId;
  });
  mocks.subscribe.mockReturnValue(vi.fn());
  mocks.list.mockResolvedValue([
    {
      transferId,
      state: "done",
      published: [{ destinationPath: "/home/example/.bigbud/transfers/scope/id/input" }],
    },
  ]);
  expect(
    await transferTerminalDrop({ executionTargetId: targetId, workspaceRoot: "/workspace" }),
  ).toEqual(["/home/example/.bigbud/transfers/scope/id/input"]);
  expect(mocks.start).toHaveBeenCalledWith(
    expect.objectContaining({
      placement: "terminalStaging",
      destination: {
        kind: "workspace",
        executionTargetId: targetId,
        workspaceRoot: "/workspace",
        relativePath: ".",
      },
    }),
  );
});
