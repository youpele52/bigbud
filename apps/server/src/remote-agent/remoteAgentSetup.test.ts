import { describe, expect, it } from "vitest";
import { Effect } from "effect";
import { artifact, source, setup, seedStable } from "./remoteAgentSetup.fixture.ts";

describe("remote agent maintenance policy integration", () => {
  it("keeps fresh admission stable-only without policy and does not discover or install", async () => {
    const f = setup();
    const stableId = await seedStable(f);

    const preparation = await f.coordinator.prepareForAdmission(f.target, "no-policy");
    expect(preparation).toEqual({});
    const connected = await f.admission.fresh(f.target, "no-policy", preparation);

    expect(connected.state.current).toBe(stableId);
    expect(f.load.refresh).not.toHaveBeenCalled();
    expect(f.installArtifact).not.toHaveBeenCalled();
  });

  it("preserves explicit manual staging and exact candidate activation", async () => {
    const f = setup();
    await f.manager.install({ executionTargetId: f.target, source });

    const preparation = await f.coordinator.prepareManualForAdmission(f.target, "manual-install");
    expect(preparation.candidateAuthorization?.buildId).toBe(preparation.requestedBuildId);
    const connected = await f.admission.fresh(f.target, "manual-install", preparation);

    expect(connected.state.current).toBe(preparation.requestedBuildId);
    expect(f.installArtifact).toHaveBeenCalledOnce();
    expect(f.load.refresh).toHaveBeenCalledOnce();
  });

  it("allows policy-approved scheduled preparation with immediate permission rechecks", async () => {
    const f = setup();
    await f.coordinator.getStatus(f.target); // Cache only an already authenticated root.
    let candidateChecks = 0;
    f.coordinator.setMaintenancePolicy(async (request) => {
      if (request.action === "preflight") return { allowed: true, policyRevision: "p1" };
      if (request.action === "scheduled-candidate") {
        candidateChecks++;
        return { allowed: true, policyRevision: "p1" };
      }
      return { allowed: false };
    });

    await f.coordinator.prepareScheduledCandidate({
      executionTargetId: f.target,
      root: f.control.root,
    });
    const state = await f.control.registry.read();

    expect(candidateChecks).toBeGreaterThan(1);
    expect(f.installArtifact).toHaveBeenCalledOnce();
    expect(state.current).toBeNull();
    expect(state.pending).toBe(state.builds[0]?.id);
  });

  it("keeps explicit retry available while scheduled policy is disabled", async () => {
    const f = setup();
    f.coordinator.setMaintenancePolicy(async () => ({ allowed: false }));

    f.coordinator.retry(f.target);
    await f.coordinator.drain();

    expect(f.installArtifact).toHaveBeenCalledOnce();
    expect((await f.control.registry.read()).pending).toBeDefined();
  });

  it("does not start the legacy automatic scheduler", async () => {
    const f = setup();

    await Effect.runPromise(Effect.scoped(f.coordinator.start));

    expect(f.load.refresh).not.toHaveBeenCalled();
    expect(f.installArtifact).not.toHaveBeenCalled();
    expect(f.connect).not.toHaveBeenCalled();
  });

  it("does not downgrade when a scheduled candidate is older than the verified stable build", async () => {
    const f = setup();
    const stableId = await seedStable(f, true, "0.2.999");
    await f.coordinator.getStatus(f.target);
    f.coordinator.setMaintenancePolicy(async (request) =>
      request.action === "preflight" || request.action === "scheduled-candidate"
        ? { allowed: true, policyRevision: "p1" }
        : { allowed: false },
    );

    await f.coordinator.prepareScheduledCandidate({
      executionTargetId: f.target,
      root: f.control.root,
    });

    expect((await f.control.registry.read()).current).toBe(stableId);
    expect(f.installArtifact).not.toHaveBeenCalled();
    expect(artifact.version).not.toBe("0.2.999");
  });
});
