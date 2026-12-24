import { describe, expect, it, vi } from "vitest";
import {
  makeRemoteAgentUpdateCoordinator,
  type RemoteAgentUpdateCoordinatorDependencies,
} from "./remoteAgentUpdate.coordinator.ts";
import { artifact, installManagerFixture, source } from "./remoteAgentInstallManager.fixtures.ts";
import type { RemoteAgentConnection } from "./remoteAgentConnection.ts";
import type { RemoteAgentInstallSourceLoader } from "./remoteAgentInstallSource.ts";
import type { RemoteAgentUpdatePolicyRequest } from "./remoteAgentUpdate.policy.ts";

const selectedTarget = "ssh:host=selected&transport=agent";
const otherTarget = "ssh:host=other&transport=agent";

function candidateConnection(): RemoteAgentConnection {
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
      ].map((name) => ({
        name,
        major: 1,
        minor: 0,
      })),
      maxFrameBytes: 1024,
      maxOperationOutputBytes: 1024,
      maxJournalBytes: 1024,
    }),
    request: async () => ({
      type: "diagnosticResponse",
      value: { accepted: true, terminal: true, message: "agent-ready" },
    }),
    close: vi.fn(),
  } as unknown as RemoteAgentConnection;
}

function dependencies(
  fixture: ReturnType<typeof installManagerFixture>,
  openControl: NonNullable<RemoteAgentUpdateCoordinatorDependencies["openControl"]>,
): RemoteAgentUpdateCoordinatorDependencies {
  const load = Object.assign(async () => source, { refresh: async () => source });
  return {
    installManager: fixture.manager,
    loadInstallSource: load as RemoteAgentInstallSourceLoader,
    openControl,
    knownTargets: async () => [selectedTarget, otherTarget],
    hasReusableCredentials: () => true,
    connect: () => candidateConnection(),
    logger: vi.fn(),
  };
}

describe("remote update admission host opt-in", () => {
  it("uses the explicitly selected host identity and fences a prepared candidate on revocation", async () => {
    const fixture = installManagerFixture();
    fixture.control.run = vi.fn(async (command: string) =>
      command.includes("launch-reserved") ? "launch-reserved" : "ready",
    );
    const openControl = vi.fn(async () => fixture.control);
    const coordinator = makeRemoteAgentUpdateCoordinator(dependencies(fixture, openControl));
    await coordinator.getStatus(selectedTarget);

    let optedIn = true;
    const policy = vi.fn(async (request: RemoteAgentUpdatePolicyRequest) => {
      if (request.action === "preflight")
        return request.executionTargetId === selectedTarget && optedIn
          ? { allowed: true as const, policyRevision: "host-grant-1" }
          : { allowed: false as const };
      if (request.action === "scheduled-candidate")
        return request.target.executionTargetId === selectedTarget && optedIn
          ? { allowed: true as const, policyRevision: "host-grant-1" }
          : { allowed: false as const };
      if (request.action === "fresh-activation")
        return request.target.executionTargetId === selectedTarget && optedIn
          ? { allowed: true as const, policyRevision: "host-grant-1" }
          : { allowed: false as const };
      return { allowed: false as const };
    });
    coordinator.setMaintenancePolicy(policy);

    await expect(coordinator.prepareForAdmission(otherTarget, "wrong-host")).resolves.toEqual({});
    expect(openControl).toHaveBeenCalledTimes(1);
    expect(fixture.installArtifact).not.toHaveBeenCalled();

    await coordinator.prepareScheduledCandidate({
      executionTargetId: selectedTarget,
      root: fixture.control.root,
    });
    const pending = (await fixture.control.registry.read()).pending!;
    await fixture.control.registry.update((state) => ({
      ...state,
      revision: state.revision + 1,
      builds: state.builds.map((build) =>
        build.id === pending ? { ...build, authenticated: true } : build,
      ),
    }));

    const prepared = await coordinator.prepareForAdmission(selectedTarget, "selected-request");
    expect(prepared.requestedBuildId).toBe(pending);
    expect(prepared.candidateAuthorization).toMatchObject({
      buildId: pending,
      policyRevision: "host-grant-1",
    });
    const freshRequest = policy.mock.calls.find(
      ([request]) => request.action === "fresh-activation",
    );
    expect(freshRequest?.[0]).toMatchObject({
      action: "fresh-activation",
      target: { executionTargetId: selectedTarget, root: fixture.control.root },
      requestId: "selected-request",
    });

    optedIn = false;
    await expect(
      prepared.candidateAuthorization?.authorize(prepared.candidateAuthorization.registryRevision),
    ).resolves.toBe(false);
    expect(fixture.installArtifact).toHaveBeenCalledOnce();
  });

  it("replays a prepared candidate only after restoring its exact host grant", async () => {
    const fixture = installManagerFixture();
    fixture.control.run = vi.fn(async (command: string) =>
      command.includes("launch-reserved") ? "launch-reserved" : "ready",
    );
    const coordinator = makeRemoteAgentUpdateCoordinator(
      dependencies(
        fixture,
        vi.fn(async () => fixture.control),
      ),
    );
    await coordinator.getStatus(selectedTarget);
    coordinator.setMaintenancePolicy(async () => ({ allowed: true, policyRevision: "grant" }));
    await coordinator.prepareScheduledCandidate({
      executionTargetId: selectedTarget,
      root: fixture.control.root,
    });
    const pending = (await fixture.control.registry.read()).pending!;
    const state = await fixture.control.registry.update((current) => ({
      ...current,
      revision: current.revision + 1,
      builds: current.builds.map((build) =>
        build.id === pending ? { ...build, authenticated: true } : build,
      ),
      admissions: [
        ...current.admissions,
        {
          id: "replay-request",
          buildId: pending,
          phase: "prepared" as const,
          epoch: "",
          requestedBuildId: pending,
        },
      ],
      pins: [
        ...current.pins,
        {
          owner: `activation:replay-request:${current.builds.find((build) => build.id === pending)!.runtime.generation}`,
          buildId: pending,
        },
      ],
    }));
    expect(state.admissions.at(-1)?.phase).toBe("prepared");

    const replay = await coordinator.prepareForAdmission(selectedTarget, "replay-request");
    expect(replay.candidateAuthorization).toMatchObject({ buildId: pending });
    expect(replay.requestedBuildId).toBe(pending);
  });
});
