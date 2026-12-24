import { posix, win32 } from "node:path";
import type { ProjectId } from "@bigbud/contracts/core/baseSchemas.ts";
import {
  WorkspaceReference,
  type ChatPathReferenceAttachment,
} from "@bigbud/contracts/orchestration/orchestration.attachments.ts";
import type {
  WorkspaceDestination,
  WorkspaceDestinationResult,
} from "@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts";
import { Effect, Schema } from "effect";
import { destinationPath } from "./WorkspaceDestination.paths.ts";
import type { WorkspaceDestinationRequest } from "./WorkspaceDestinationResolver.ts";

export interface WorkspaceDestinationSelection {
  readonly request: WorkspaceDestinationRequest;
  readonly destination: WorkspaceDestination;
}

type Lookup<T> = Effect.Effect<T, "offline" | "untrusted" | "unavailable">;
export interface WorkspaceDestinationLookups {
  /** Caller-scoped server snapshot, never supplied by the attachment. */
  readonly lookupReference?: (
    destinationId: string,
  ) => Lookup<WorkspaceDestinationSelection | null>;
  /** All exact saved aliases for this spelling. Never fuzzy or first-match. */
  readonly lookupProjectAliases?: (alias: string) => Lookup<readonly ProjectId[]>;
}

type ReferenceHint = Pick<ChatPathReferenceAttachment, "workspace" | "path" | "entryKind">;
type Resolution = Effect.Effect<WorkspaceDestinationResult>;
interface Dependencies extends WorkspaceDestinationLookups {
  readonly hostTarget: (alias: string) => Lookup<string>;
  readonly search: (text: string) => Resolution;
  readonly resolve: (request: WorkspaceDestinationRequest) => Resolution;
  readonly revalidate: (
    request: WorkspaceDestinationRequest,
    previous: WorkspaceDestination,
  ) => Resolution;
}

export function makeDestinationReferenceResolvers({
  hostTarget,
  lookupReference,
  lookupProjectAliases,
  search,
  resolve,
  revalidate,
}: Dependencies) {
  const resolveReference = Effect.fn("WorkspaceDestinationResolver.resolveReference")(
    function* ({ workspace, path, entryKind }: ReferenceHint) {
      if (!lookupReference || !Schema.is(WorkspaceReference)(workspace)) return null;
      const held = yield* lookupReference(workspace.destinationId);
      if (!held) return null;
      const { destination, request } = held;
      const { owner, canonicalRoot, suffix, scope, projectId, worktreePath } = destination;
      const kind = worktreePath
        ? "worktree"
        : projectId && !(scope === "file" && destination.id.startsWith("catalog:"))
          ? "project"
          : "path";
      const paths = owner.platform === "win32" ? win32 : posix;
      if (
        workspace.destinationId !== destination.id ||
        workspace.hostId !== owner.hostIdentity ||
        workspace.kind !== kind ||
        entryKind !== (scope === "file" ? "file" : "directory") ||
        destinationPath(path, owner.platform) !== paths.join(canonicalRoot, ...suffix) ||
        (scope === "file" && /[\\/]$/.test(path))
      )
        return null;
      const checked = yield* revalidate(request, destination);
      return checked.status === "resolved" ? { request, destination: checked.destination } : null;
    },
    Effect.catch(() => Effect.succeed(null)),
  );

  const resolveProjectAlias = Effect.fn("WorkspaceDestinationResolver.resolveProjectAlias")(
    function* (alias: string, hostAlias?: string | null, worktreePath?: string) {
      if (
        !alias ||
        alias.length > 256 ||
        alias.trim() !== alias ||
        alias.includes("\0") ||
        /[\\/]/.test(alias)
      )
        return null;
      const result = yield* search(alias);
      if (result.status !== "candidates" || result.truncated) return null;
      const explicit = lookupProjectAliases ? yield* lookupProjectAliases(alias) : [];
      const local = hostAlias?.toLowerCase() === "this computer";
      const target = hostAlias ? (local ? "local" : yield* hostTarget(hostAlias)) : null;
      const exact = result.candidates.filter(
        (candidate) =>
          (!target || target === candidate.executionTargetId) &&
          candidate.title.toLowerCase() === alias.toLowerCase(),
      );
      const ids = new Set([...explicit, ...exact.map((candidate) => candidate.projectId)]);
      const projectId = ids.values().next().value;
      if (ids.size !== 1 || !projectId) return null;
      const match = exact[0];
      if (match && match.status !== "available") return null;
      if (target && !match) return null;
      const request = {
        projectId,
        ...(worktreePath ? { worktreePath } : {}),
        ...(hostAlias == null || local ? {} : { hostAlias }),
      };
      const resolved = yield* resolve(request);
      if (resolved.status !== "resolved") return null;
      const { destination } = resolved;
      const { owner } = destination;
      if (
        match &&
        (match.executionTargetId !== owner.executionTargetId ||
          !match.workspaceRoot ||
          destinationPath(worktreePath ?? match.workspaceRoot, owner.platform) !==
            destination.canonicalRoot)
      )
        return null;
      return { request, destination };
    },
    Effect.catch(() => Effect.succeed(null)),
  );
  return { resolveReference, resolveProjectAlias };
}
