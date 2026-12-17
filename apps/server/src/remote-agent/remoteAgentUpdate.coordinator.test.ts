import * as Effect from "effect/Effect";
import { describe, expect, it, vi } from "vitest";

import {
  makeRemoteAgentUpdateCoordinator,
  type RemoteAgentUpdateCoordinatorDependencies,
} from "./remoteAgentUpdate.coordinator.ts";
import { artifact, installManagerFixture, source } from "./remoteAgentInstallManager.fixtures.ts";
import type { RemoteAgentConnection } from "./remoteAgentConnection.ts";
import type { RemoteAgentInstallSourceLoader } from "./remoteAgentInstallSource.ts";
import type { RemoteAgentInventory } from "./remoteAgentUpdate.inventory.ts";

function loader(): RemoteAgentInstallSourceLoader {
  const load = Object.assign(async () => source, {
    refresh: async () => source,
  });
  return load;
}

function candidateConnection(): RemoteAgentConnection {
  const response = {
    type: "diagnosticResponse",
    value: {
      requestId: "ignored",
      operationId: "ignored",
      accepted: true,
      terminal: true,
      message: "agent-ready",
    },
  } as const;
  return {
    handshake: async () => ({
      protocolMajor: 1,
      protocolMinor: 2,
      agentVersion: artifact.version,
      buildDigest: artifact.buildDigest,
      os: "linux",
      architecture: "aarch64",
      agentInstanceId: "candidate",
      agentEpoch: "epoch-1",
      capabilities: [
        "diagnostic",
        "workspace.files",
        "workspace.search",
        "workspace.write",
        "workspace.watch",
        "process.run",
        "process.attach",
        "terminal.pty",
      ].map((name) => ({ name, major: 1, minor: 0 })),
      maxFrameBytes: 1024,
      maxOperationOutputBytes: 1024,
      maxJournalBytes: 1024,
    }),
    request: async () => response,
    close: vi.fn(),
  } as unknown as RemoteAgentConnection;
}

function inventory(noncompliant = false): RemoteAgentInventory {
  return {
    entries: [],
    uniqueDigests: new Set(),
    partialCandidate: false,
    unknownOwner: false,
    untracked: false,
    uncertain: false,
    noncompliant,
  };
}

function dependencies(
  fixture: ReturnType<typeof installManagerFixture>,
): RemoteAgentUpdateCoordinatorDependencies {
  return {
    installManager: fixture.manager,
    loadInstallSource: loader(),
    openControl: async () => fixture.control,
    knownTargets: async () => [],
    hasReusableCredentials: () => true,
    connect: () => candidateConnection(),
    logger: vi.fn(),
  };
}

describe("remote agent update coordinator", () => {
  it("does not run legacy preparation from startup, source changes, or authentication", async () => {
    const fixture = installManagerFixture();
    fixture.control.run = vi.fn(async (command: string) =>
      command.includes("launch-reserved") ? "launch-reserved" : "ready",
    );
    const refresh = vi.fn(async () => source);
    const load = Object.assign(async () => source, { refresh });
    const openControl = vi.fn(async () => fixture.control);
    const coordinator = makeRemoteAgentUpdateCoordinator({
      ...dependencies(fixture),
      loadInstallSource: load,
      openControl,
      knownTargets: async () => ["ssh:known"],
    });

    await coordinator.sourceChanged();
    coordinator.enqueue({ target: "ssh:known", trigger: "authenticated", authenticated: true });
    await coordinator.drain();

    expect(refresh).not.toHaveBeenCalled();
    expect(fixture.installArtifact).not.toHaveBeenCalled();
    expect(openControl).not.toHaveBeenCalled();
  });

  it("admits only a signed staged candidate during an authorized reconnect without reinstalling", async () => {
    const fixture = installManagerFixture();
    fixture.control.run = vi.fn(async (command: string) =>
      command.includes("launch-reserved") ? "launch-reserved" : "ready",
    );
    const coordinator = makeRemoteAgentUpdateCoordinator(dependencies(fixture));
    await coordinator.getStatus("ssh:known");
    coordinator.setMaintenancePolicy(async () => ({ allowed: true, policyRevision: "1" }));
    await coordinator.prepareScheduledCandidate({
      executionTargetId: "ssh:known",
      root: fixture.control.root,
    });
    const { pending } = await fixture.control.registry.read();
    expect(pending).toBeTruthy();
    // The fixture stages explicitly untrusted development bytes. Trust must be
    // established independently before the same pending identity is admissible.
    expect(
      (await coordinator.prepareForAdmission("ssh:known", "untrusted")).candidateAuthorization,
    ).toBeUndefined();
    await fixture.control.registry.update((state) => ({
      ...state,
      revision: state.revision + 1,
      builds: state.builds.map((build) =>
        build.id === pending ? Object.assign({}, build, { authenticated: true }) : build,
      ),
    }));
    const selected = await coordinator.prepareForAdmission("ssh:known", "fresh-authorized");
    expect(selected.candidateAuthorization?.buildId).toBe(pending);
    expect(fixture.installArtifact).toHaveBeenCalledOnce();
    coordinator.setMaintenancePolicy(undefined);
    expect(
      await selected.candidateAuthorization?.authorize(
        selected.candidateAuthorization.registryRevision,
      ),
    ).toBe(false);
    expect(await coordinator.prepareForAdmission("ssh:known", "fresh-after-disable")).toEqual({});
  });

  it("preserves explicit retry preparation", async () => {
    const fixture = installManagerFixture();
    fixture.control.run = vi.fn(async (command: string) =>
      command.includes("launch-reserved") ? "launch-reserved" : "ready",
    );
    const coordinator = makeRemoteAgentUpdateCoordinator(dependencies(fixture));

    coordinator.retry("ssh:known");
    await coordinator.drain();

    expect(fixture.installArtifact).toHaveBeenCalledOnce();
    expect((await fixture.control.registry.read()).updates.at(-1)).toMatchObject({
      phase: "ready-for-reconnect",
      outcome: "ready",
    });
  });

  it("does not open SSH or prompt when startup credentials are unavailable", async () => {
    const fixture = installManagerFixture();
    const openControl = vi.fn(async () => fixture.control);
    const coordinator = makeRemoteAgentUpdateCoordinator({
      ...dependencies(fixture),
      openControl,
      hasReusableCredentials: () => false,
    });

    coordinator.enqueue({ target: "ssh:password", trigger: "scheduled" });
    await coordinator.drain();
    expect(openControl).not.toHaveBeenCalled();
    await expect(coordinator.getStatus("ssh:password")).resolves.toMatchObject({
      phase: "waiting-for-authentication",
    });
  });

  it("starts its scheduler through an Effect scope and exposes durable status", async () => {
    const fixture = installManagerFixture();
    const scheduler = {
      start: vi.fn(),
      stop: vi.fn(),
      enqueue: vi.fn(),
      refreshNow: async () => undefined,
      tick: async () => undefined,
      drain: async () => undefined,
    };
    const coordinator = makeRemoteAgentUpdateCoordinator({ ...dependencies(fixture), scheduler });

    await Effect.runPromise(Effect.scoped(coordinator.start));
    expect(coordinator.getStatus).toBeTypeOf("function");
    expect(scheduler.start).not.toHaveBeenCalled();
    expect(scheduler.stop).toHaveBeenCalledOnce();
  });

  it("retains the reserved candidate when health verification is uncertain", async () => {
    const fixture = installManagerFixture();
    Object.assign(fixture.control, { inventory: async () => inventory() });
    fixture.control.run = vi.fn(async (command: string) =>
      command.includes("launch-reserved") ? "launch-reserved" : "ready",
    );
    const connection = candidateConnection();
    const uncertainConnection = {
      ...connection,
      request: async () => {
        throw new Error("network unavailable");
      },
    } as unknown as RemoteAgentConnection;
    const coordinator = makeRemoteAgentUpdateCoordinator({
      ...dependencies(fixture),
      connect: () => uncertainConnection,
    });

    coordinator.retry("ssh:known");
    await coordinator.drain();

    const state = await fixture.control.registry.read();
    expect(state.updates.at(-1)).toMatchObject({ phase: "uncertain", outcome: "uncertain" });
    expect(state.slotReservations).toEqual([
      expect.objectContaining({ phase: "occupied", buildId: state.builds[0]?.id }),
    ]);
    await expect(coordinator.getStatus("ssh:known")).resolves.toMatchObject({
      phase: "verification-unavailable",
    });
  });

  it("reports physical capacity noncompliance without attempting preparation", async () => {
    const fixture = installManagerFixture();
    Object.assign(fixture.control, { inventory: async () => inventory(true) });
    const openControl = vi.fn(async () => fixture.control);
    const coordinator = makeRemoteAgentUpdateCoordinator({
      ...dependencies(fixture),
      openControl,
    });

    await expect(coordinator.getStatus("ssh:known")).resolves.toMatchObject({
      phase: "capacity-noncompliant",
      reason:
        "bigbud could not verify every file in the remote installation, so it left the installation unchanged.",
    });
    expect(openControl).toHaveBeenCalledOnce();
    expect(fixture.installArtifact).not.toHaveBeenCalled();
  });

  it("coalesces source changes without triggering legacy preparation", async () => {
    const fixture = installManagerFixture();
    fixture.control.run = vi.fn(async (command: string) =>
      command.includes("launch-reserved") ? "launch-reserved" : "ready",
    );
    const refresh = vi.fn(async () => source);
    const load = Object.assign(async () => source, { refresh });
    const coordinator = makeRemoteAgentUpdateCoordinator({
      ...dependencies(fixture),
      loadInstallSource: load,
      knownTargets: async () => ["ssh:known", "ssh:known"],
    });

    await Promise.all([coordinator.sourceChanged(), coordinator.sourceChanged()]);
    await coordinator.drain();

    expect(refresh).not.toHaveBeenCalled();
    expect(fixture.installArtifact).not.toHaveBeenCalled();
  });

  it("lists cached verified targets even when their policy is off", async () => {
    const fixture = installManagerFixture();
    const coordinator = makeRemoteAgentUpdateCoordinator({
      ...dependencies(fixture),
      knownTargets: async () => ["ssh:known", "ssh:known", "ssh:uncached"],
    });
    await coordinator.getStatus("ssh:known");
    const policy = vi.fn(async () => ({ allowed: false as const }));
    coordinator.setMaintenancePolicy(policy);

    await expect(coordinator.listEligibleTargets()).resolves.toEqual([
      { executionTargetId: "ssh:known", root: fixture.control.root },
    ]);
    expect(policy).not.toHaveBeenCalled();
  });

  it("checks release metadata for a known agent without preparing an installation", async () => {
    const fixture = installManagerFixture();
    const coordinator = makeRemoteAgentUpdateCoordinator(dependencies(fixture));
    const target = { executionTargetId: "ssh:known", root: fixture.control.root };
    await coordinator.getStatus(target.executionTargetId);
    await expect(coordinator.checkRelease?.({ ...target, root: "changed" })).rejects.toThrow();
    await expect(coordinator.checkRelease?.(target)).resolves.toBe(artifact.version);
    expect(fixture.installArtifact).not.toHaveBeenCalled();
    expect((await fixture.control.registry.read()).updates).toHaveLength(0);
  });

  it("does not contact a cached target when its maintenance preflight is denied", async () => {
    const fixture = installManagerFixture();
    const openControl = vi.fn(async () => fixture.control);
    const coordinator = makeRemoteAgentUpdateCoordinator({
      ...dependencies(fixture),
      openControl,
    });
    await coordinator.getStatus("ssh:known");
    openControl.mockClear();
    coordinator.setMaintenancePolicy(async () => ({ allowed: false }));

    await coordinator.prepareScheduledCandidate({
      executionTargetId: "ssh:known",
      root: fixture.control.root,
    });
    expect(openControl).not.toHaveBeenCalled();
    expect(fixture.installArtifact).not.toHaveBeenCalled();
  });

  it("rechecks scheduled policy immediately before candidate effects", async () => {
    const fixture = installManagerFixture();
    fixture.control.run = vi.fn(async (command: string) =>
      command.includes("launch-reserved") ? "launch-reserved" : "ready",
    );
    const coordinator = makeRemoteAgentUpdateCoordinator(dependencies(fixture));
    await coordinator.getStatus("ssh:known");
    let candidateChecks = 0;
    coordinator.setMaintenancePolicy(async (request) => {
      if (request.action === "preflight") return { allowed: true, policyRevision: "policy-1" };
      if (request.action === "scheduled-candidate" && candidateChecks++ === 0)
        return { allowed: true, policyRevision: "policy-1" };
      return { allowed: false };
    });

    await coordinator.prepareScheduledCandidate({
      executionTargetId: "ssh:known",
      root: fixture.control.root,
    });
    expect(candidateChecks).toBeGreaterThan(1);
    expect(fixture.installArtifact).not.toHaveBeenCalled();
  });

  it("stops before candidate launch when policy is revoked after installation", async () => {
    const fixture = installManagerFixture();
    const coordinator = makeRemoteAgentUpdateCoordinator(dependencies(fixture));
    await coordinator.getStatus("ssh:known");
    let candidateChecks = 0;
    coordinator.setMaintenancePolicy(async (request) => {
      if (request.action === "preflight") return { allowed: true, policyRevision: "p1" };
      if (request.action === "scheduled-candidate" && candidateChecks++ < 3)
        return { allowed: true, policyRevision: "p1" };
      return { allowed: false };
    });

    await coordinator.prepareScheduledCandidate({
      executionTargetId: "ssh:known",
      root: fixture.control.root,
    });

    expect(fixture.installArtifact).toHaveBeenCalledOnce();
    expect(fixture.control.run).not.toHaveBeenCalled();
    expect(candidateChecks).toBe(4);
  });

  it("does not prompt or open SSH for disabled legacy sources", async () => {
    const fixture = installManagerFixture();
    const openControl = vi.fn(async () => fixture.control);
    const refresh = vi.fn(async () => source);
    const load = Object.assign(async () => source, { refresh });
    const coordinator = makeRemoteAgentUpdateCoordinator({
      ...dependencies(fixture),
      loadInstallSource: load,
      openControl,
      knownTargets: async () => ["ssh:password"],
      hasReusableCredentials: () => false,
    });

    await coordinator.sourceChanged();
    await coordinator.drain();

    expect(refresh).not.toHaveBeenCalled();
    expect(openControl).not.toHaveBeenCalled();
    expect(fixture.installArtifact).not.toHaveBeenCalled();
  });
});
