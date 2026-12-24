import { posix } from "node:path";
import { isDeepStrictEqual } from "node:util";
import * as Effect from "effect/Effect";
import { restoreWorkspaceOption } from "./WorkspaceContinuity.ts";
import {
  destinationPath,
  isWorkspaceDestinationEntry,
  matchesDestinationPath,
} from "./WorkspaceDestination.paths.ts";
import type { WorkspaceDestinationSelection } from "./WorkspaceDestination.references.ts";
import type { WorkspaceDestinationResolver } from "./WorkspaceDestinationResolver.ts";
import type { Grant } from "./WorkspaceTaskAccess.types.ts";
import type { WorkspaceTargetSpan } from "./WorkspaceTaskIntent.ts";

// The file grant pins its own parent and leaf. Pin the checkout independently:
// for a nested file, its parent is not the worktree root. Never use an opaque
// resolver ID or transport generation as the checkout identity across restarts.
export function workerWorktreeBase(
  selection: WorkspaceDestinationSelection,
  span: WorkspaceTargetSpan,
) {
  const { request, destination } = selection;
  const { worktreePath, projectId, owner } = destination;
  if (
    !projectId ||
    !worktreePath ||
    span.worktreePath !== worktreePath ||
    !span.relative ||
    owner.platform === "win32" ||
    destinationPath(worktreePath, owner.platform) !== worktreePath ||
    destination.scope !== "file" ||
    !destination.leafIdentity ||
    destination.revision !== owner.bindingRevision ||
    !("projectId" in request) ||
    request.projectId !== projectId ||
    request.worktreePath !== worktreePath ||
    request.file?.relative !== span.relative
  )
    return null;
  const { base } = request.file;
  if (
    base.projectId !== projectId ||
    base.worktreePath !== worktreePath ||
    base.canonicalRoot !== worktreePath ||
    base.scope !== "subtree" ||
    base.suffix.length ||
    !base.rootIdentity ||
    base.leafIdentity !== base.rootIdentity ||
    base.revision !== destination.revision ||
    !isDeepStrictEqual(base.owner, owner) ||
    !isWorkspaceDestinationEntry(base, span.relative) ||
    !matchesDestinationPath(destination, posix.join(worktreePath, span.relative)) ||
    (destination.canonicalRoot === worktreePath && destination.rootIdentity !== base.rootIdentity)
  )
    return null;
  return base;
}

// Recovery must not resolve the project by name again. The original slot digest
// also covers the checkout root and the frozen recipient metadata.
export const restoreWorkerWorktree = Effect.fn("WorkspaceWorker.restoreWorktree")(function* (
  resolver: typeof WorkspaceDestinationResolver.Service,
  span: WorkspaceTargetSpan,
  prior: Grant,
) {
  if (
    !prior.destination.projectId ||
    !span.relative ||
    prior.destination.worktreePath !== span.worktreePath
  )
    return null;
  const restored = yield* restoreWorkspaceOption(resolver, { ...prior, operation: "inspect" });
  if (
    !restored ||
    !("projectId" in restored.request) ||
    !("file" in restored.request) ||
    restored.request.file.relative !== span.relative
  )
    return null;
  const hostAlias = span.host?.toLowerCase() === "this computer" ? undefined : span.host;
  return {
    destination: restored.destination,
    request: { ...restored.request, ...(hostAlias ? { hostAlias } : {}) },
  };
});
