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

  const result = await admission;
  expect(result.state.current).toBe(before.current);
  expect(result.state.admissions.find((entry) => entry.id === "fenced-revocation")?.buildId).toBe(
    before.current,
  );
});
