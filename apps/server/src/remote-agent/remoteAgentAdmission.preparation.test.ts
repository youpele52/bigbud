import { describe, expect, it, vi } from "vitest";
import { fixture } from "./remoteAgentAdmission.fixtures.ts";
import { makeRemoteAgentAdmissionPreparation } from "./remoteAgentUpdate.admission.ts";

describe("guarded connection preparation", () => {
  it("limits request churn before any release discovery or installation", async () => {
    const f = fixture();
    const target = `rate-${crypto.randomUUID()}`;
    const failure = new Error("Metadata unavailable.");
    const prepare = vi.fn(async () => {
      throw failure;
    });
    for (let index = 0; index < 8; index++)
      await expect(f.admission.fresh(target, `attempt-${index}`, prepare)).rejects.toBe(failure);
    await expect(f.admission.fresh(target, "overflow", prepare)).rejects.toMatchObject({
      code: "ADMISSION_RATE_LIMITED",
    });
    expect(prepare).toHaveBeenCalledTimes(8);
    expect(f.connect).not.toHaveBeenCalled();
    expect((await f.control.registry.read()).admissions).toEqual([]);
  });

  it("serializes preparation and admission together so the next request observes the committed selection", async () => {
    const f = fixture();
    const target = `serial-${crypto.randomUUID()}`;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const firstPreparation = vi.fn(async () => {
      await gate;
      return {};
    });
    const secondPreparation = vi.fn(async () => {
      expect((await f.control.registry.read()).currentConnectionId).toBe("first");
      return {};
    });
    const first = f.admission.fresh(target, "first", firstPreparation);
    const second = f.admission.fresh(target, "second", secondPreparation);
    await vi.waitFor(() => expect(firstPreparation).toHaveBeenCalledOnce());
    expect(secondPreparation).not.toHaveBeenCalled();
    release();
    await Promise.all([first, second]);
    expect(secondPreparation).toHaveBeenCalledOnce();
  });

  it("replays a manually authorized prepared candidate without staging it again", async () => {
    const f = fixture();
    const requestId = "manual-replay";
    const state = await f.control.registry.read();
    const buildId = state.pending!;
    await f.control.registry.update((current) => ({
      ...current,
      revision: current.revision + 1,
      admissions: [
        ...current.admissions,
        { id: requestId, buildId, phase: "prepared" as const, epoch: "" },
      ],
      pins: [...current.pins, { owner: `activation:${requestId}:g3`, buildId }],
    }));
    const discover = vi.fn(async () => ({
      requestedBuildId: buildId,
      requestedVersion: "0.2.209",
    }));
    const prepare = makeRemoteAgentAdmissionPreparation({
      openControl: async () => f.control,
      runPreparation: (_key, run) => run(),
      targetIdentity: (executionTargetId, root) => ({ executionTargetId, root }),
      discover,
      manual: true,
      authorize: vi.fn(async () => ({ allowed: false as const })),
    });

    const result = await prepare("ssh:manual", requestId, buildId);

    expect(discover).toHaveBeenCalledWith(
      "ssh:manual",
      f.control,
      expect.objectContaining({ refreshSource: false, inspectOnly: true, exactBuildId: buildId }),
    );
    expect(result.candidateAuthorization).toMatchObject({
      buildId,
      policyRevision: "explicit-manual",
    });
    await expect(
      result.candidateAuthorization?.authorize(result.candidateAuthorization.registryRevision),
    ).resolves.toBe(true);
    expect(discover).toHaveBeenCalledOnce();
  });
});
