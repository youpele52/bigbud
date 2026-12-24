import { withPolicyFence } from "../maintenance/policyFence.ts";
import type { RemoteAgentControl } from "./remoteAgentControl.ts";
import { RemoteAgentAdmissionError } from "./remoteAgentAdmission.types.ts";
import { assertPreparedRemoteAgentAdmission } from "./remoteAgentAdmission.reconcile.ts";
import {
  pinRemoteAgentBuild,
  promoteRemoteAgentBuild,
} from "./remoteAgentInstall.registry.transitions.ts";
import type { RemoteAgentRegistry } from "./remoteAgentInstall.registry.ts";
import { assertRemoteAgentCandidateAuthorized } from "./remoteAgentAdmission.policy.ts";
import type { RemoteAgentAdmissionPreparation } from "./remoteAgentUpdate.admission.types.ts";

export async function commitRemoteAgentAdmission(input: {
  readonly control: RemoteAgentControl;
  readonly attemptState: RemoteAgentRegistry;
  readonly requestId: string;
  readonly buildId: string;
  readonly epoch: string;
  readonly selectedEpoch: string;
  readonly preparation: RemoteAgentAdmissionPreparation;
  readonly failureCode?: string;
}) {
  return withPolicyFence(async () => {
    const commitState = await input.control.registry.read();
    const commitAdmission = commitState.admissions.find((entry) => entry.id === input.requestId);
    const commitLaunch = commitState.launches.find(
      (entry) => entry.buildId === input.buildId && entry.phase === "ready",
    );
    await assertRemoteAgentCandidateAuthorized(commitState, input.buildId, input.preparation);
    if (
      !commitAdmission ||
      commitAdmission.phase !== "prepared" ||
      commitAdmission.buildId !== input.buildId ||
      !commitLaunch ||
      commitLaunch.epoch !== input.selectedEpoch ||
      input.epoch !== input.selectedEpoch
    )
      throw new RemoteAgentAdmissionError(
        "ADMISSION_CONFLICT",
        "This fresh connection changed concurrently; retry the same request.",
      );
    const previousConnectionId = commitState.currentConnectionId;
    const state = await input.control.registry.update((current) => {
      const admission = assertPreparedRemoteAgentAdmission(
        current,
        input.attemptState,
        input.requestId,
        input.buildId,
      );
      const launch = current.launches.find(
        (entry) => entry.buildId === input.buildId && entry.phase === "ready",
      );
      if (
        current.pending !== commitState.pending ||
        (current.pending === input.buildId &&
          input.preparation.candidateAuthorization?.buildId !== input.buildId) ||
        !launch ||
        launch.epoch !== input.selectedEpoch
      )
        throw new RemoteAgentAdmissionError(
          "ADMISSION_CONFLICT",
          "This fresh connection changed concurrently; retry the same request.",
        );
      const pinned = pinRemoteAgentBuild(current, `connection:${input.requestId}`, input.buildId);
      return promoteRemoteAgentBuild({ ...pinned, revision: current.revision }, input.buildId, {
        id: input.requestId,
        epoch: input.epoch,
        ...(admission.requestedBuildId ? { requestedBuildId: admission.requestedBuildId } : {}),
        ...(input.failureCode ? { failureCode: input.failureCode } : {}),
      });
    });
    return { state, previousConnectionId };
  });
}
