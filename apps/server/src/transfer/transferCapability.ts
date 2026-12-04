import type {
  TransferEndpoint,
  TransferPlacement,
} from "@bigbud/contracts/transfer/transfer.schema.ts";

export interface TransferTargetCapabilities {
  readonly transferDeltaVersion?: number;
  readonly directSshAvailable: boolean;
}

export type TransferRoute =
  | { readonly kind: "local" }
  | { readonly kind: "agent"; readonly executionTargetId: string }
  | { readonly kind: "directSsh"; readonly executionTargetId: string }
  | { readonly kind: "remoteToRemoteRefused" }
  | { readonly kind: "unsupported"; readonly executionTargetId: string };

export interface TransferRouteInput {
  readonly sources: ReadonlyArray<TransferEndpoint>;
  readonly destination: TransferEndpoint;
  readonly placement: TransferPlacement;
  readonly targetCapabilities: ReadonlyMap<string, TransferTargetCapabilities>;
}

/** Selects only existing transports; authorization and workspace resolution remain server-owned. */
export function selectTransferRoute(input: TransferRouteInput): TransferRoute {
  if (input.sources.length === 0) return { kind: "unsupported", executionTargetId: "" };
  const sourceKinds = new Set(input.sources.map((source) => source.kind));
  if (sourceKinds.size !== 1) return { kind: "unsupported", executionTargetId: "" };
  const sourceKind = input.sources[0]?.kind;
  if (!sourceKind) return { kind: "unsupported", executionTargetId: "" };
  if (sourceKind === "workspace" && input.destination.kind === "workspace") {
    return { kind: "remoteToRemoteRefused" };
  }
  if (sourceKind === "local" && input.destination.kind === "local") {
    return input.placement === "tree"
      ? { kind: "local" }
      : { kind: "unsupported", executionTargetId: "" };
  }
  const workspace = sourceKind === "workspace" ? input.sources[0] : input.destination;
  if (!workspace || workspace.kind !== "workspace") {
    return { kind: "unsupported", executionTargetId: "" };
  }
  const capabilities = input.targetCapabilities.get(workspace.executionTargetId);
  if (capabilities?.transferDeltaVersion === 1) {
    return { kind: "agent", executionTargetId: workspace.executionTargetId };
  }
  if (input.placement === "tree" && capabilities?.directSshAvailable) {
    return { kind: "directSsh", executionTargetId: workspace.executionTargetId };
  }
  return { kind: "unsupported", executionTargetId: workspace.executionTargetId };
}
