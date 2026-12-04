import { dirname, basename } from "node:path";

import type { NewTransferJob } from "./transferJournal.ts";
import type { ResolvedTransferEndpoint, ResolvedTransferSpec } from "./transferResolvedSpec.ts";

const pathsOf = (endpoint: ResolvedTransferEndpoint) =>
  endpoint.kind === "local" ? endpoint.paths : endpoint.relativePaths;

const workspaceOf = (endpoint: ResolvedTransferEndpoint) =>
  endpoint.kind === "workspace" ? endpoint : undefined;

/** Converts authorized endpoints into the persistence representation without accepting RPC data. */
export function resolvedSpecToJob(spec: ResolvedTransferSpec, createdAt: string): NewTransferJob {
  const source = spec.sources[0]!;
  const sourceWorkspace = workspaceOf(source);
  const destinationWorkspace = workspaceOf(spec.destination);
  const localSourcePaths = spec.sources.flatMap((endpoint) =>
    endpoint.kind === "local" ? endpoint.paths : endpoint.relativePaths,
  );
  const destinationPaths = pathsOf(spec.destination);
  const destinationRelative = destinationWorkspace
    ? destinationPaths[0]!
    : basename(destinationPaths[0]!);
  return {
    transferId: spec.transferId,
    direction: spec.direction,
    kind: spec.kind,
    sourceTargetId: sourceWorkspace?.executionTargetId ?? null,
    sourceRoot:
      sourceWorkspace?.workspaceRoot ??
      (source.kind === "local" ? dirname(source.paths[0]!) : null),
    sourcePaths: localSourcePaths,
    destinationTargetId: destinationWorkspace?.executionTargetId ?? null,
    destinationRoot:
      destinationWorkspace?.workspaceRoot ??
      (spec.destination.kind === "local" ? dirname(spec.destination.paths[0]!) : null),
    destinationRelative,
    placement: spec.placement,
    createdAt,
    expiresAt: new Date(Date.parse(createdAt) + 24 * 60 * 60 * 1_000).toISOString(),
  };
}
