import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connectRemoteAgentEffect } from "./wsRemoteAgentAdmission.ts";
import { remoteAgentAdmission } from "../remote-agent/remoteAgentAdmission.ts";
import type { RemoteAgentUpdateCoordinatorShape } from "../remote-agent/remoteAgentUpdate.coordinator.ts";
import * as compositionModule from "../remote-agent/remoteAgentDefault.ts";
import * as existingBindingModule from "../remote-agent/remoteAgentAdmission.existing.ts";
import * as activationModule from "../remote-agent/remoteAgentActivation.ts";

vi.mock("../remote-agent/remoteAgentServerLayer.ts", () => ({
  isRemoteAgentConfigured: () => true,
}));
vi.mock("../remote-agent/remoteAgentInstall.maintenance.ts", () => ({
  scheduleRemoteAgentCleanup: vi.fn(),
}));
afterEach(() => vi.restoreAllMocks());
const input = {
  executionTargetId: "ssh:host=fixture&transport=agent",
  requestId: "same-request",
  intent: "fresh" as const,
};

describe("remote agent explicit connection RPC", () => {
  it("passes the connection-specific update warning into durable admission", async () => {
    const preparation = { warning: "Release metadata unavailable.", requestedVersion: "0.2.209" };
    const prepareForAdmission = vi.fn(async () => preparation);
    const fresh = vi
      .spyOn(remoteAgentAdmission, "fresh")
      .mockImplementation(async (_target, _id, prepare) => {
        expect(typeof prepare).toBe("function");
        expect(await (prepare as () => Promise<unknown>)()).toEqual(preparation);
        throw new Error("admission probe");
      });
    await expect(
      Effect.runPromise(
        connectRemoteAgentEffect(input, {
          prepareForAdmission,
        } as unknown as RemoteAgentUpdateCoordinatorShape),
      ),
    ).rejects.toThrow("admission probe");
    expect(fresh).toHaveBeenCalledWith(
      input.executionTargetId,
      input.requestId,
      expect.any(Function),
    );
  });

  it("waits for readiness before admitting the same request", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const prepareForAdmission = vi.fn(() => gate);
    const admitted = vi.fn();
    const fresh = vi
      .spyOn(remoteAgentAdmission, "fresh")
      .mockImplementation(async (_target, _id, prepare) => {
        await (prepare as () => Promise<unknown>)();
        admitted();
        throw new Error("admission probe");
      });
    const coordinator = { prepareForAdmission } as unknown as RemoteAgentUpdateCoordinatorShape;
    const pending = Effect.runPromise(connectRemoteAgentEffect(input, coordinator));
    const result = expect(pending).rejects.toThrow("admission probe");
    await vi.waitFor(() =>
      expect(prepareForAdmission).toHaveBeenCalledWith(input.executionTargetId, input.requestId),
    );
    expect(admitted).not.toHaveBeenCalled();
    release();
    await result;
    expect(fresh).toHaveBeenCalledWith(
      input.executionTargetId,
      input.requestId,
      expect.any(Function),
    );
    expect(admitted).toHaveBeenCalledOnce();
  });

  it("reports preparation failure with manual SSH guidance and never attempts admission", async () => {
    const admitted = vi.fn();
    vi.spyOn(remoteAgentAdmission, "fresh").mockImplementation(async (_target, _id, prepare) => {
      await (prepare as () => Promise<unknown>)();
      admitted();
      throw new Error("should not admit");
    });
    const prepareForAdmission = vi
      .fn()
      .mockRejectedValue(new Error("Supervisor handshake timed out"));
    await expect(
      Effect.runPromise(
        connectRemoteAgentEffect(input, {
          prepareForAdmission,
        } as unknown as RemoteAgentUpdateCoordinatorShape),
      ),
    ).rejects.toThrow(
      "Supervisor handshake timed out. You can switch Connection method to Direct SSH",
    );
    expect(admitted).not.toHaveBeenCalled();
    expect(input.executionTargetId).toContain("transport=agent");
  });

  it("rejects an explicitly Direct SSH target before agent preparation", async () => {
    const prepareForAdmission = vi.fn();
    await expect(
      Effect.runPromise(
        connectRemoteAgentEffect(
          { ...input, executionTargetId: "ssh:host=fixture&transport=direct-ssh" },
          { prepareForAdmission } as unknown as RemoteAgentUpdateCoordinatorShape,
        ),
      ),
    ).rejects.toThrow("This project uses Direct SSH");
    expect(prepareForAdmission).not.toHaveBeenCalled();
  });

  it("retries the configured runtime without install, update preparation, retirement, or restart", async () => {
    const binding = {
      runtime: {
        generation: "existing-generation",
        version: "1.2.3",
      },
      expectedEpoch: "existing-epoch",
      connectionId: "existing-connection",
    };
    const getBound = vi.fn().mockResolvedValue({});
    const prepareForAdmission = vi.fn();
    const retireAfterActivation = vi.fn();
    const fresh = vi.spyOn(remoteAgentAdmission, "fresh");
    const activate = vi.spyOn(activationModule, "activateRemoteAgentFresh");
    vi.spyOn(existingBindingModule, "resolveExistingManagedRemoteAgentBinding").mockResolvedValue(
      binding as never,
    );
    vi.spyOn(compositionModule, "getConfiguredRemoteAgentComposition").mockReturnValue({
      managed: true,
      pool: { getBound },
    } as never);

    const connected = await Effect.runPromise(
      connectRemoteAgentEffect(
        { ...input, intent: "retry-existing", replace: false },
        { prepareForAdmission } as unknown as RemoteAgentUpdateCoordinatorShape,
        { retireAfterActivation },
      ),
    );

    expect(connected).toMatchObject({
      currentVersion: "1.2.3",
      connectionId: "existing-connection",
      outcome: "selected",
    });
    expect(getBound).toHaveBeenCalledExactlyOnceWith(input.executionTargetId, binding, [
      "terminal.pty",
    ]);
    expect(prepareForAdmission).not.toHaveBeenCalled();
    expect(retireAfterActivation).not.toHaveBeenCalled();
    expect(fresh).not.toHaveBeenCalled();
    expect(activate).not.toHaveBeenCalled();
  });

  it("rejects retry requests that ask to replace an active runtime", async () => {
    const getBound = vi.fn();
    vi.spyOn(compositionModule, "getConfiguredRemoteAgentComposition").mockReturnValue({
      managed: true,
      pool: { getBound },
    } as never);
    await expect(
      Effect.runPromise(
        connectRemoteAgentEffect({ ...input, intent: "retry-existing", replace: true }),
      ),
    ).rejects.toThrow("Retry cannot replace or retire an agent runtime.");
    expect(getBound).not.toHaveBeenCalled();
  });
});
