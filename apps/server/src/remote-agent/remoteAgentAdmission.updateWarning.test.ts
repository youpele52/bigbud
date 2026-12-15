import { describe, expect, it, vi } from "vitest";
import { fixture } from "./remoteAgentAdmission.fixtures.ts";
import { remoteAgentRuntimeSummary } from "./remoteAgentStatus.ts";
import { statusFromState } from "./remoteAgentUpdate.status.ts";
import { firstRemoteAgentSelection } from "./remoteAgentAdmission.selection.ts";

describe("connection update warnings", () => {
  it("selects only the healthy stable runtime after failed update preparation and preserves warning on replay", async () => {
    const f = fixture();
    const before = await f.control.registry.read();
    const preparation = {
      requestedBuildId: before.pending!,
      requestedVersion: "0.2.209",
      warning: "Candidate readiness timed out.",
    };
    const connected = await f.admission.fresh("update-failure", "warning", preparation);
    expect(connected.state.current).toBe(before.current);
    expect(connected.state.pending).toBe(before.pending);
    expect(remoteAgentRuntimeSummary(connected.state)).toMatchObject({
      outcome: "fallback",
      currentVersion: "0.2.207",
      requestedVersion: preparation.requestedVersion,
      warning: preparation.warning,
    });
    expect(
      connected.state.admissions.find((entry) => entry.id === "warning")?.requestedBuildId,
    ).toBeUndefined();
    expect(
      statusFromState("update-failure", "/tmp/agent", connected.state, false, "warning").reason,
    ).toBe(preparation.warning);
    const replayed = await f.admission.fresh("update-failure", "warning", {
      requestedVersion: "0.2.210",
      warning: "A different later failure.",
    });
    expect(remoteAgentRuntimeSummary(replayed.state)).toEqual(
      remoteAgentRuntimeSummary(connected.state),
    );
    expect(f.connect.mock.calls.every(([, runtime]) => runtime.generation === "g2")).toBe(true);
  });

  it("never selects a prepared pending candidate from absent or empty preparation", async () => {
    for (const preparation of [undefined, {}] as const) {
      const f = fixture();
      const before = await f.control.registry.read();
      const connected = await f.admission.fresh("stable-only", "stable-only", preparation);
      expect(connected.state.admissions.find((entry) => entry.id === "stable-only")?.buildId).toBe(
        before.current,
      );
      expect(f.connect.mock.calls.every(([, runtime]) => runtime.generation === "g2")).toBe(true);
    }
  });

  it("does not treat a pending ID as stable when referenced as current", async () => {
    const f = fixture();
    const state = await f.control.registry.read();
    const pending = state.pending!;

    expect(
      firstRemoteAgentSelection({ ...state, current: pending, predecessor: null }, {}),
    ).toEqual({
      primary: null,
    });
  });

  it("requires exact current authorization before selecting a pending candidate", async () => {
    const f = fixture();
    const before = await f.control.registry.read();
    const authorize = vi.fn(async () => true);
    const connected = await f.admission.fresh("authorized", "authorized", {
      requestedBuildId: before.pending!,
      candidateAuthorization: {
        buildId: before.pending!,
        registryRevision: before.revision,
        policyRevision: "policy-7",
        authorize,
      },
    });
    expect(connected.state.current).toBe(before.pending);
    expect(authorize).toHaveBeenCalled();
    expect(f.connect.mock.calls.some(([, runtime]) => runtime.generation === "g3")).toBe(true);
  });

  it("falls back to stable when candidate authorization is revoked before activation", async () => {
    const f = fixture();
    const before = await f.control.registry.read();
    let calls = 0;
    const connected = await f.admission.fresh("revoked", "revoked", {
      requestedBuildId: before.pending!,
      candidateAuthorization: {
        buildId: before.pending!,
        registryRevision: before.revision,
        policyRevision: "policy-7",
        authorize: async () => ++calls === 1,
      },
    });
    expect(connected.state.current).toBe(before.current);
    expect(connected.state.admissions.find((entry) => entry.id === "revoked")?.buildId).toBe(
      before.current,
    );
    expect(f.connect.mock.calls.every(([, runtime]) => runtime.generation === "g2")).toBe(true);
  });

  it("records unavailable update discovery without inventing a requested version or build", async () => {
    const f = fixture();
    const result = await f.admission.fresh("source-offline", "offline", {
      warning: "Release metadata is unavailable.",
    });
    const summary = remoteAgentRuntimeSummary(result.state);
    expect(summary).toMatchObject({
      outcome: "fallback",
      warning: "Release metadata is unavailable.",
    });
    expect(summary.requestedVersion).toBeUndefined();
    expect(summary.requestedBuildId).toBeUndefined();
  });

  it("does not bless an unauthenticated legacy runtime or select pending when fallback is required", async () => {
    const f = fixture();
    await f.control.registry.update((state) => ({
      ...state,
      revision: state.revision + 1,
      builds: state.builds.map((build) =>
        build.id === state.current ? { ...build, authenticated: false } : build,
      ),
    }));
    await expect(
      f.admission.fresh("untrusted", "blocked", { warning: "Download failed." }),
    ).rejects.toMatchObject({ code: "ADMISSION_UNAVAILABLE" });
    expect(f.connect).not.toHaveBeenCalled();
  });

  it("retains the warning through a lost commit response and history retirement", async () => {
    const f = fixture();
    const update = f.control.registry.update;
    let lost = false;
    vi.spyOn(f.control.registry, "update").mockImplementation(async (transition) => {
      const state = await update(transition);
      if (!lost && state.currentConnectionId === "lost-warning") {
        lost = true;
        throw new Error("Commit response lost.");
      }
      return state;
    });
    const preparation = { warning: "Download failed.", requestedVersion: "0.2.209" };
    await expect(f.admission.fresh("lost-warning", "lost-warning", preparation)).rejects.toThrow();
    const recovered = await f.admission.fresh("lost-warning", "lost-warning");
    expect(remoteAgentRuntimeSummary(recovered.state)).toMatchObject({
      ...preparation,
      outcome: "fallback",
    });
    const next = await f.admission.fresh("lost-warning", "next");
    expect(
      next.state.admissionRetirements?.find((entry) => entry.id === "lost-warning"),
    ).toMatchObject({ ...preparation, outcome: "fallback" });
    expect(
      statusFromState("lost-warning", "/tmp/agent", next.state, false, "lost-warning").reason,
    ).toBe(preparation.warning);
  });
});
