import { expect, it } from "vitest";
import { withPolicyFence } from "../maintenance/policyFence.ts";
import { fixture } from "./remoteAgentAdmission.fixtures.ts";

it("rechecks candidate authorization after a fenced policy revocation", async () => {
  const f = fixture();
  const before = await f.control.registry.read();
  let authorized = true;
  let releasePolicy!: () => void;
  let acquired!: () => void;
  const policyHeld = new Promise<void>((resolve) => (acquired = resolve));
  const release = new Promise<void>((resolve) => (releasePolicy = resolve));
  const originalConnect = f.connect.getMockImplementation()!;
  f.connect.mockImplementation((target, runtime) => {
    const connection = originalConnect(target, runtime);
    const handshake = connection.handshake.bind(connection);
    connection.handshake = async (...args) => {
      void withPolicyFence(async () => {
        acquired();
        await release;
      });
      await policyHeld;
      return handshake(...args);
    };
    return connection;
  });

  const admission = f.admission.fresh("fenced-revocation", "fenced-revocation", {
    requestedBuildId: before.pending!,
    candidateAuthorization: {
      buildId: before.pending!,
      registryRevision: before.revision,
      policyRevision: "policy-1",
      authorize: async () => authorized,
    },
  });
  await policyHeld;
  authorized = false;
  releasePolicy();

  await expect(admission).rejects.toMatchObject({ code: "ADMISSION_RETIRED" });
  const revoked = await f.control.registry.read();
  expect(revoked.current).toBe(before.current);
  expect(revoked.pending).toBe(before.pending);
  expect(revoked.admissions).not.toContainEqual(
    expect.objectContaining({ id: "fenced-revocation" }),
  );
  expect(revoked.admissionRetirements).toContainEqual(
    expect.objectContaining({
      id: "fenced-revocation",
      buildId: before.pending,
      outcome: "rejected",
      failureCode: "UPDATE_AUTHORIZATION_REVOKED",
    }),
  );
  expect(f.connect.mock.calls.map(([, runtime]) => runtime.generation)).toEqual(["g3"]);

  const fresh = await f.admission.fresh("fenced-revocation", "stable-after-revocation");
  expect(fresh.state.current).toBe(before.current);
  expect(f.connect.mock.calls.at(-1)?.[1].generation).toBe("g2");
});
