import { RemoteAgentAdmissionError } from "./remoteAgentAdmission.types.ts";
import type { RemoteAgentRegistry } from "./remoteAgentInstall.registry.ts";
import type { RemoteAgentAdmissionPreparation } from "./remoteAgentUpdate.admission.types.ts";
import { firstRemoteAgentSelection } from "./remoteAgentAdmission.selection.ts";

/** Admission records one exact selection before readiness verification; it never reselects on replay. */
export async function planRemoteAgentSelection(
  state: RemoteAgentRegistry,
  preparation: RemoteAgentAdmissionPreparation,
) {
  const planned = firstRemoteAgentSelection(state, preparation);
  if (
    planned.primary === state.pending &&
    preparation.candidateAuthorization &&
    !(await preparation.candidateAuthorization.authorize(state.revision))
  )
    return firstRemoteAgentSelection(
      state,
      preparation.warning === undefined ? {} : { warning: preparation.warning },
    );
  return planned;
}

export function assertRemoteAgentCandidateSelection(
  state: RemoteAgentRegistry,
  buildId: string | null | undefined,
  preparation: RemoteAgentAdmissionPreparation,
): void {
  if (
    buildId === state.pending &&
    (!preparation.candidateAuthorization ||
      preparation.candidateAuthorization.registryRevision !== state.revision)
  )
    throw new RemoteAgentAdmissionError(
      "ADMISSION_CONFLICT",
      "The authorized candidate changed before selection; retry the same request.",
    );
}

export async function assertRemoteAgentCandidateAuthorized(
  state: RemoteAgentRegistry,
  buildId: string,
  preparation: RemoteAgentAdmissionPreparation,
): Promise<void> {
  if (
    buildId === state.pending &&
    (!preparation.candidateAuthorization ||
      preparation.candidateAuthorization.buildId !== buildId ||
      !(await preparation.candidateAuthorization.authorize(state.revision)))
  )
    throw new RemoteAgentAdmissionError(
      "ADMISSION_CONFLICT",
      "Candidate authorization changed before activation; retry the same request.",
    );
}
