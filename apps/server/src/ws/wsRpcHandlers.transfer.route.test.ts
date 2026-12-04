import { Effect, Option } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TransferStartInput } from "@bigbud/contracts/transfer/transfer.rpc.ts";
import type { RemoteAgentTransferProxyShape } from "../remote-agent/remoteAgentTransferProxy.ts";
import { resetSshOwnerProductionOwnerForTest } from "../ssh/sshOwnerProductionRegistry.ts";
import { selectTransferRpcRoute } from "./wsRpcHandlers.transfer.route.ts";

afterEach(() => resetSshOwnerProductionOwnerForTest());

const input: TransferStartInput = {
  sources: [{ kind: "local", path: "/tmp/source" }],
  destination: {
    kind: "workspace",
    executionTargetId: "ssh:host=box",
    workspaceRoot: "/workspace",
    relativePath: "destination",
  },
  placement: "tree",
  sourceGrants: [],
};

describe("selectTransferRpcRoute", () => {
  it("prefers an advertised transfer.delta 1.0 route", async () => {
    const close = vi.fn(async () => undefined);
    const proxy = {
      openDedicated: vi.fn(async () => ({
        hello: { capabilities: [{ name: "transfer.delta", major: 1, minor: 0 }] },
        close,
      })),
    } as unknown as RemoteAgentTransferProxyShape;
    await expect(
      Effect.runPromise(selectTransferRpcRoute(input, "ssh:host=box", Option.some(proxy))),
    ).resolves.toEqual({ kind: "agent", executionTargetId: "ssh:host=box" });
    expect(close).toHaveBeenCalledOnce();
  });

  it("returns a typed owner-unavailable refusal when neither route exists", async () => {
    resetSshOwnerProductionOwnerForTest();
    await expect(
      Effect.runPromise(selectTransferRpcRoute(input, "ssh:host=box", Option.none())),
    ).rejects.toThrow("Direct SSH owner is unavailable");
  });
});
