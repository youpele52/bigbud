export interface RemoteAgentCandidateAuthorization {
  readonly buildId: string;
  readonly registryRevision: number;
  readonly policyRevision: string;
  readonly authorize: (registryRevision: number) => Promise<boolean>;
}

export interface RemoteAgentAdmissionPreparation {
  readonly requestedBuildId?: string;
  readonly requestedVersion?: string;
  readonly warning?: string;
  readonly candidateAuthorization?: RemoteAgentCandidateAuthorization;
}
