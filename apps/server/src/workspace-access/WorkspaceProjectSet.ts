import * as Effect from "effect/Effect";
import type { WorkspaceDestinationResolver } from "./WorkspaceDestinationResolver.ts";
import { destinationPath, sameWorkspaceDestination } from "./WorkspaceDestination.paths.ts";
import type { WorkspaceDestinationSelection } from "./WorkspaceDestination.references.ts";
import type { WorkspaceUserSegment } from "./WorkspaceTaskIntent.provenance.ts";
import type { Grant } from "./WorkspaceTaskAccess.types.ts";

// A frozen read-only set, not a wildcard grant. Never expand on continuation,
// silently truncate, or resolve names against a second catalog snapshot.
export const inspectProjectSet = Effect.fn("WorkspaceRequest.inspectProjectSet")(function* (
  resolver: typeof WorkspaceDestinationResolver.Service,
  origin: WorkspaceUserSegment,
  backendId: string,
  qualified?: (grant: Grant) => boolean,
) {
  if (
    origin.references?.length ||
    !/^(?:please )?(?:inspect|review|check) all (?:my )?(?:projects|workspaces)(?: (?:read-only|only for reading|for outdated dependencies))?[.!?]?$/iu.test(
      origin.text.trim(),
    )
  )
    return null;
  const page = yield* resolver.search("");
  if (page.status !== "candidates" || page.truncated || page.candidates.length > 64)
    return { kind: "narrow" as const };
  const members = yield* Effect.forEach(
    page.candidates,
    (candidate) =>
      Effect.gen(function* () {
        const request = { projectId: candidate.projectId };
        if (!candidate.workspaceRoot || candidate.status !== "available") return null;
        const found = yield* resolver.resolve(request);
        if (found.status !== "resolved") return null;
        const { destination } = found;
        if (
          destination.owner.backendId !== backendId ||
          destination.owner.executionTargetId !== candidate.executionTargetId ||
          destination.scope !== "subtree" ||
          destination.suffix.length ||
          destination.canonicalRoot !==
            destinationPath(candidate.workspaceRoot, destination.owner.platform) ||
          !destination.leafIdentity ||
          (qualified && !qualified({ destination, operation: "browse" }))
        )
          return null;
        return { request, destination };
      }),
    { concurrency: 3 },
  );
  const selected: WorkspaceDestinationSelection[] = [];
  const unavailable: string[] = [];
  for (const [index, member] of members.entries()) {
    if (!member) {
      unavailable.push(page.candidates[index]!.title);
      continue;
    }
    if (!selected.some((entry) => sameWorkspaceDestination(entry.destination, member.destination)))
      selected.push(member);
  }
  return { kind: "set" as const, selected, unavailable };
});
