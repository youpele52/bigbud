import type { TransferPlacement } from "@bigbud/contracts/transfer/transfer.schema.ts";
import type { TransferDirection, TransferKind } from "./transferJournal.ts";

const resolvedSpecBrand: unique symbol = Symbol("ResolvedTransferSpec");

export type ResolvedTransferEndpoint =
  | {
      readonly kind: "local";
      /** Canonical absolute paths, resolved and authorized by the server-side caller. */
      readonly paths: ReadonlyArray<string>;
    }
  | {
      readonly kind: "workspace";
      readonly executionTargetId: string;
      /** Server-resolved workspace root and confined relative paths. */
      readonly workspaceRoot: string;
      readonly relativePaths: ReadonlyArray<string>;
    };

/** Internal-only input. Constructed after server-side resolution and authorization. */
export interface ResolvedTransferSpec {
  readonly [resolvedSpecBrand]: true;
  readonly transferId: string;
  readonly sources: ReadonlyArray<ResolvedTransferEndpoint>;
  readonly destination: ResolvedTransferEndpoint;
  readonly placement: TransferPlacement;
  readonly direction: TransferDirection;
  readonly kind: Extract<TransferKind, "agent" | "directSsh" | "browserUpload">;
  readonly literalOnly?: boolean;
}

/** Internal resolver seam: public RPC schemas must never be passed directly here. */
export function makeResolvedTransferSpec(
  input: Omit<ResolvedTransferSpec, typeof resolvedSpecBrand>,
): ResolvedTransferSpec {
  if (!/^[0-9a-f]{32}$/.test(input.transferId)) {
    throw new TypeError("Resolved transfer ID must be 16-byte lowercase hex.");
  }
  if (input.sources.length === 0) throw new TypeError("A transfer requires a source.");
  const destinationPaths =
    input.destination.kind === "local" ? input.destination.paths : input.destination.relativePaths;
  if (destinationPaths.length !== 1)
    throw new TypeError("A transfer requires one destination path.");
  const endpoints = [...input.sources, input.destination];
  for (const endpoint of endpoints) {
    if (endpoint.kind === "local") {
      if (endpoint.paths.length === 0 || endpoint.paths.some((path) => !path.startsWith("/"))) {
        throw new TypeError("Resolved local transfer paths must be canonical absolute paths.");
      }
    } else if (
      !endpoint.executionTargetId ||
      !endpoint.workspaceRoot.startsWith("/") ||
      endpoint.relativePaths.length === 0 ||
      endpoint.relativePaths.some((path) => path.startsWith("/") || path.split("/").includes(".."))
    ) {
      throw new TypeError("Workspace transfer endpoint is not resolved and confined.");
    }
  }
  const sourceKinds = new Set(input.sources.map((endpoint) => endpoint.kind));
  const sourceIsWorkspace = input.sources[0]?.kind === "workspace";
  const routeDirection = sourceIsWorkspace ? "download" : "upload";
  if (
    input.direction !== routeDirection ||
    (input.placement === "terminalStaging" && input.destination.kind !== "workspace")
  ) {
    throw new TypeError("Resolved transfer direction or placement does not match its endpoints.");
  }
  const sourceWorkspaceIds = new Set(
    input.sources.flatMap((endpoint) =>
      endpoint.kind === "workspace" ? [endpoint.executionTargetId] : [],
    ),
  );
  const sourceWorkspaceRoots = new Set(
    input.sources.flatMap((endpoint) =>
      endpoint.kind === "workspace"
        ? [`${endpoint.executionTargetId}\u0000${endpoint.workspaceRoot}`]
        : [],
    ),
  );
  if (
    sourceKinds.size > 1 ||
    sourceWorkspaceIds.size > 1 ||
    sourceWorkspaceRoots.size > 1 ||
    (sourceWorkspaceIds.size > 0 && input.destination.kind === "workspace") ||
    (sourceWorkspaceIds.size === 0 && input.destination.kind !== "workspace")
  ) {
    throw new TypeError("Agent transfer specs require exactly one authorized workspace target.");
  }
  return { ...input, [resolvedSpecBrand]: true };
}
