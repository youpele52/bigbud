import { beforeEach, describe, expect, it, vi } from "vitest";
import { resolveExistingManagedRemoteAgentBinding } from "./remoteAgentAdmission.existing.ts";

const control = vi.hoisted(() => ({
  registry: { read: vi.fn(), update: vi.fn() },
}));
vi.mock("./remoteAgentControl.ts", () => ({
  openRemoteAgentControl: vi.fn(async () => control),
}));

const runtime = {
  generation: "existing-generation",
  version: "1.2.3",
  sha256: "a".repeat(64),
  buildDigest: "build-digest",
  targetTriple: "x86_64-unknown-linux-gnu",
  origin: "managed",
  binaryPath: "/remote/current/agent",
  statePath: "/remote/state",
  socketPath: "/remote/state/agent.sock",
  logPath: "/remote/state/agent.log",
};

beforeEach(() => {
  control.registry.read.mockReset();
  control.registry.update.mockReset();
});

describe("resolveExistingManagedRemoteAgentBinding", () => {
  it("refuses to discover or launch an agent when no runtime is configured", async () => {
    control.registry.read.mockResolvedValue({ current: null, builds: [], launches: [] });
    await expect(
      resolveExistingManagedRemoteAgentBinding("ssh:host=fixture&transport=agent"),
    ).resolves.toBeUndefined();
    expect(control.registry.read).toHaveBeenCalledOnce();
    expect(control.registry.update).not.toHaveBeenCalled();
  });

  it("returns only the already-selected healthy runtime without registry mutation", async () => {
    control.registry.read.mockResolvedValue({
      current: "build-1",
      currentConnectionId: "connection-1",
      pending: null,
      restartReservations: [],
      updates: [],
      builds: [
        {
          id: "build-1",
          authenticated: true,
          binary: "present",
          health: "healthy",
          runtime,
        },
      ],
      launches: [{ buildId: "build-1", phase: "ready", epoch: "epoch-1" }],
    });
    await expect(
      resolveExistingManagedRemoteAgentBinding("ssh:host=fixture&transport=agent"),
    ).resolves.toEqual({
      runtime,
      expectedEpoch: "epoch-1",
      connectionId: "connection-1",
    });
    expect(control.registry.read).toHaveBeenCalledOnce();
    expect(control.registry.update).not.toHaveBeenCalled();
  });

  it.each([
    { binary: "absent", health: "healthy" },
    { binary: "present", health: "quarantined" },
  ])("rejects an unavailable or quarantined runtime: $binary/$health", async (fields) => {
    control.registry.read.mockResolvedValue({
      current: "build-1",
      pending: null,
      restartReservations: [],
      updates: [],
      builds: [{ id: "build-1", authenticated: true, ...fields, runtime }],
      launches: [{ buildId: "build-1", phase: "ready", epoch: "epoch-1" }],
    });
    await expect(
      resolveExistingManagedRemoteAgentBinding("ssh:host=fixture&transport=agent"),
    ).resolves.toBeUndefined();
    expect(control.registry.update).not.toHaveBeenCalled();
  });
});
