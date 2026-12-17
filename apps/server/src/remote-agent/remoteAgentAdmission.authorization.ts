import type { RemoteAgentAdmissionPreparation } from "./remoteAgentUpdate.admission.types.ts";
import type { RemoteAgentControl } from "./remoteAgentControl.ts";
import type { RemoteAgentRegistry } from "./remoteAgentInstall.registry.ts";
import { fencePreparedRemoteAgentAdmission } from "./remoteAgentInstall.registry.admission.ts";
import { RemoteAgentAdmissionError } from "./remoteAgentAdmission.types.ts";

export async function assertPreparedCandidateAuthorization(input: {
  readonly control: RemoteAgentControl;
  readonly requestId: string;
  readonly prior: RemoteAgentRegistry["admissions"][number] | undefined;
  readonly prepared: RemoteAgentRegistry["admissions"][number];
  readonly state: RemoteAgentRegistry;
  readonly preparation: RemoteAgentAdmissionPreparation;
}): Promise<void> {
  if (input.prior?.phase !== "prepared") return;
  const candidateReplay =
    input.prior.requestedBuildId === input.prior.buildId ||
    input.prepared.buildId === input.state.pending;
  if (!candidateReplay) return;
  const authorization = input.preparation.candidateAuthorization;
  const authorized =
    input.prepared.buildId === input.state.pending &&
    authorization?.buildId === input.prepared.buildId &&
    authorization.registryRevision === input.state.revision &&
    (await authorization.authorize(input.state.revision));
  if (authorized) return;
  const fenced = await input.control.registry.update((current) =>
    fencePreparedRemoteAgentAdmission(
      current,
      input.requestId,
      input.prepared.buildId,
      "UPDATE_AUTHORIZATION_REVOKED",
    ),
  );
  if (!fenced.admissionRetirements?.some((entry) => entry.id === input.requestId))
    throw new RemoteAgentAdmissionError(
      "ADMISSION_CONFLICT",
      "The prepared candidate changed while its authorization was being revoked.",
    );
  throw new RemoteAgentAdmissionError(
    "ADMISSION_RETIRED",
    "The prepared remote candidate is no longer authorized. Start a fresh connection request to use the stable runtime.",
  );
}

export async function retireCandidateAfterAuthorizationRevocation(input: {
  readonly control: RemoteAgentControl;
  readonly requestId: string;
  readonly buildId: string;
  readonly cause: unknown;
}): Promise<boolean> {
  const cause = input.cause;
  if (
    !(cause instanceof RemoteAgentAdmissionError) ||
    cause.code !== "ADMISSION_CONFLICT" ||
    !cause.message.startsWith("Candidate authorization changed")
  )
    return false;
  const fenced = await input.control.registry.update((current) =>
    fencePreparedRemoteAgentAdmission(
      current,
      input.requestId,
      input.buildId,
      "UPDATE_AUTHORIZATION_REVOKED",
    ),
  );
  return !!fenced.admissionRetirements?.some((entry) => entry.id === input.requestId);
}
