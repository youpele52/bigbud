import { posix, win32 } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type {
  WorkspaceDestination,
  WorkspaceDestinationOwner,
} from "@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts";
import { LOCAL_EXECUTION_TARGET_ID } from "@bigbud/contracts/core/baseSchemas.ts";
import {
  destinationPath,
  isWorkspaceDestinationEntry,
  matchesDestinationPath,
} from "./WorkspaceDestination.paths.ts";
import type { WorkspaceReferenceEntry } from "@bigbud/contracts/orchestration/orchestration.workspaceAccess.ts";
import * as Effect from "effect/Effect";
import type { WorkspaceDestinationSelection } from "./WorkspaceDestination.references.ts";
import type {
  WorkspaceDestinationResolver,
  WorkspaceDestinationRequest,
} from "./WorkspaceDestinationResolver.ts";
import type { Grant, Task } from "./WorkspaceTaskAccess.types.ts";

type Resolver = typeof WorkspaceDestinationResolver.Service;

type Restoration =
  | {
      readonly status: "ok";
      readonly task: Task;
      readonly selected: readonly WorkspaceDestinationSelection[];
    }
  | { readonly status: "missing" | "offline" | "changed" };
const changed = { status: "changed" } as const;
const missing = { status: "missing" } as const;
const offline = { status: "offline" } as const;

// A renewed transport can only change its incarnation, never the host, account,
// project, physical directory, leaf identity or operation. Never carry transfer,
// creation or delegation authority across turns.
export function sameRenewableGrant(before: Grant, after: Grant) {
  const { destination: old } = before;
  const operations =
    old.scope === "file" ? ["inspect", "propose"] : ["metadata", "list", "browse", "review"];
  const { revision, owner } = after.destination;
  return (
    operations.includes(before.operation) &&
    old.revision === old.owner.bindingRevision &&
    Number.isSafeInteger(revision) &&
    revision > 0 &&
    revision === owner.bindingRevision &&
    !!old.leafIdentity &&
    isDeepStrictEqual(after, {
      ...before,
      destination: { ...old, revision, owner: { ...old.owner, bindingRevision: revision } },
    })
  );
}

const pathOf = (d: WorkspaceDestination) => (d.owner.platform === "win32" ? win32 : posix);
export function activeReferences(task: Task): WorkspaceReferenceEntry[] {
  if (task.status !== "active" || task.assignmentId) return [];
  const references: WorkspaceReferenceEntry[] = [];
  const seen = new Set<string>();
  for (const { destination: d, operation } of task.grants) {
    if (
      seen.has(d.id) ||
      !d.leafIdentity ||
      !["inspect", "metadata", "list", "browse", "review"].includes(operation)
    )
      continue;
    const path = pathOf(d).join(d.canonicalRoot, ...d.suffix);
    const name = pathOf(d).basename(path);
    if (!name || name.length > 255 || d.owner.hostIdentity.length > 255 || references.length >= 16)
      continue;
    seen.add(d.id);
    references.push({
      name,
      path,
      entryKind: d.scope === "file" ? "file" : "directory",
      workspace: {
        destinationId: d.id,
        hostId: d.owner.hostIdentity,
        hostLabel: d.owner.hostIdentity,
        kind: d.worktreePath ? "worktree" : d.projectId ? "project" : "path",
      },
    });
  }
  return references;
}

const renewOwner = Effect.fn("WorkspaceContinuity.owner")(function* (
  resolver: Resolver,
  d: WorkspaceDestination,
) {
  const { executionTargetId } = d.owner;
  if (executionTargetId === LOCAL_EXECUTION_TARGET_ID) return resolver.localOwner;
  return yield* resolver
    .resolveOwner({ executionTargetId })
    .pipe(Effect.catch((status) => Effect.succeed(status === "offline" ? offline : changed)));
});

function renewed(d: WorkspaceDestination, owner: WorkspaceDestinationOwner) {
  if (!isDeepStrictEqual({ ...d.owner, bindingRevision: owner.bindingRevision }, owner))
    return null;
  return { ...d, owner, revision: owner.bindingRevision };
}

// A frozen request never repeats a name/alias search or chooses a different checkout.
const rebuildRequest = Effect.fn("WorkspaceContinuity.request")(function* (
  resolver: Resolver,
  task: Pick<Task, "grants">,
  d: WorkspaceDestination,
  catalogSnapshot: ReturnType<Resolver["search"]>,
) {
  const paths = pathOf(d);
  const path = paths.join(d.canonicalRoot, ...d.suffix);
  if (!d.projectId)
    return {
      target: { executionTargetId: d.owner.executionTargetId },
      path,
      scope: d.scope,
    } satisfies WorkspaceDestinationRequest;
  const project = {
    projectId: d.projectId,
    ...(d.worktreePath ? { worktreePath: d.worktreePath } : {}),
  };
  if (d.scope === "subtree") return project;
  const pinned = task.grants.find(
    ({ destination: base }) =>
      base.scope === "subtree" &&
      base.projectId === d.projectId &&
      base.worktreePath === d.worktreePath,
  )?.destination;
  let base = pinned && renewed(pinned, d.owner);
  if (pinned && !base) return changed;
  if (!base) {
    // Older exact-file grants record the parent, not an additional directory grant.
    // Verify the catalog target before looking up any project filesystem metadata.
    const catalog = yield* catalogSnapshot;
    if (catalog.status !== "candidates") return catalog.status === "offline" ? offline : missing;
    const found = catalog.candidates.find((row) => row.projectId === d.projectId);
    if (!found) return missing;
    if (found.executionTargetId !== d.owner.executionTargetId) return changed;
    if (found.status === "offline") return offline;
    const root = destinationPath(d.worktreePath ?? found.workspaceRoot ?? "", d.owner.platform);
    if (!root || found.status !== "available") return changed;
    const child = paths.relative(root, path);
    if (!child || child === ".." || child.startsWith(`..${paths.sep}`) || paths.isAbsolute(child))
      return changed;
    const observed = yield* resolver.resolve(project);
    if (observed.status !== "resolved") return observed.status === "offline" ? offline : changed;
    base = observed.destination;
    if (base.canonicalRoot !== root || !isDeepStrictEqual(base.owner, d.owner)) return changed;
  }
  const relative = paths.relative(base.canonicalRoot, path);
  if (
    base.projectId !== d.projectId ||
    base.worktreePath !== d.worktreePath ||
    base.scope !== "subtree" ||
    base.suffix.length ||
    base.rootIdentity !== base.leafIdentity ||
    !relative ||
    !isWorkspaceDestinationEntry(base, relative) ||
    paths.join(base.canonicalRoot, relative) !== path
  )
    return changed;
  return { ...project, file: { relative, base } } satisfies WorkspaceDestinationRequest;
});

// A question option can be revalidated independently, without granting or
// opening any of its unselected siblings.
export const restoreWorkspaceOption = Effect.fn("WorkspaceContinuity.option")(function* (
  resolver: Resolver,
  grant: Grant,
) {
  const d = grant.destination;
  if (d.owner.backendId !== resolver.localOwner?.backendId || !sameRenewableGrant(grant, grant))
    return null;
  const owner = yield* renewOwner(resolver, d);
  if (!owner || "status" in owner) return null;
  const expected = renewed(d, owner);
  if (!expected) return null;
  const request = yield* rebuildRequest(
    resolver,
    { grants: [grant] },
    expected,
    Effect.suspend(() => resolver.search("")),
  );
  if ("status" in request) return null;
  const result = yield* resolver.revalidate(request, expected);
  return result.status === "resolved" && isDeepStrictEqual(result.destination, expected)
    ? { request, destination: expected }
    : null;
});

export const restoreWorkspaceScope = Effect.fn("WorkspaceContinuity.restore")(function* (
  resolver: Resolver,
  task: Task,
): Effect.fn.Return<Restoration> {
  if (
    task.assignmentId ||
    !["active", "waiting", "suspended"].includes(task.status) ||
    !task.grants.length ||
    task.grants.length > 64
  )
    return missing;
  if (task.backendId !== resolver.localOwner?.backendId) return changed;
  const frozen = new Map<string, WorkspaceDestination>();
  for (const grant of task.grants) {
    const d = grant.destination;
    if (!sameRenewableGrant(grant, grant)) return missing;
    if (
      d.owner.backendId !== task.backendId ||
      (d.worktreePath && !d.projectId) ||
      !matchesDestinationPath(d, pathOf(d).join(d.canonicalRoot, ...d.suffix)) ||
      (frozen.has(d.id) && !isDeepStrictEqual(frozen.get(d.id), d))
    )
      return changed;
    frozen.set(d.id, d);
  }
  const owners = new Map<string, WorkspaceDestinationOwner>();
  const expectedEntries: WorkspaceDestination[] = [];
  for (const d of frozen.values()) {
    const owner = owners.get(d.owner.executionTargetId) ?? (yield* renewOwner(resolver, d));
    if (!owner) return missing;
    if ("status" in owner) return owner;
    owners.set(owner.executionTargetId, owner);
    const expected = renewed(d, owner);
    if (!expected) return changed;
    expectedEntries.push(expected);
  }
  const byId = new Map<string, WorkspaceDestinationSelection>();
  const catalogSnapshot = yield* Effect.cached(Effect.suspend(() => resolver.search("")));
  for (const expected of expectedEntries) {
    const request = yield* rebuildRequest(resolver, task, expected, catalogSnapshot);
    if ("status" in request) return request;
    const observed = yield* resolver.revalidate(request, expected);
    if (observed.status !== "resolved") return observed.status === "offline" ? offline : changed;
    if (!isDeepStrictEqual(observed.destination, expected)) return changed;
    byId.set(expected.id, { request, destination: expected });
  }
  const grants: Grant[] = [];
  for (const old of task.grants) {
    const entry = byId.get(old.destination.id);
    if (!entry) return missing;
    const next = { operation: old.operation, destination: entry.destination };
    if (!sameRenewableGrant(old, next)) return changed;
    grants.push(next);
  }
  return { status: "ok", task: { ...task, grants }, selected: [...byId.values()] };
});
