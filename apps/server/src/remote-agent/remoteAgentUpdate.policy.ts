export interface RemoteAgentUpdateTargetIdentity {
  readonly executionTargetId: string;
  readonly root: string;
}

export type RemoteAgentUpdatePolicyRequest =
  | {
      readonly action: "activated";
      readonly target: RemoteAgentUpdateTargetIdentity;
      readonly version: string;
      readonly buildId: string;
    }
  | { readonly action: "preflight"; readonly executionTargetId: string }
  | {
      readonly action: "scheduled-candidate";
      readonly target: RemoteAgentUpdateTargetIdentity;
      readonly registryRevision: number;
    }
  | {
      readonly action: "fresh-activation";
      readonly target: RemoteAgentUpdateTargetIdentity;
      readonly registryRevision: number;
      readonly requestId: string;
    };

export type RemoteAgentUpdatePolicyDecision =
  | { readonly allowed: false }
  | { readonly allowed: true; readonly policyRevision: string };

export type RemoteAgentUpdatePolicy = (
  request: RemoteAgentUpdatePolicyRequest,
) => Promise<RemoteAgentUpdatePolicyDecision>;
