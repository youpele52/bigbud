import { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import {
  persistWorkspacePin,
  restoreWorkspacePin,
  hasWorkspacePins,
} from "./WorkspaceCatalogPins.ts";
import {
  destinationPath,
  destinationPaths,
  isWorkspaceDestinationEntry,
} from "./WorkspaceDestination.paths.ts";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { ChatPathReferenceAttachment } from "@bigbud/contracts/orchestration/orchestration.attachments.ts";
import { WorkspaceReferenceEntry } from "@bigbud/contracts/orchestration/orchestration.workspaceAccess.ts";
import {
  WorkspaceDestination,
  type WorkspaceDestinationCandidate,
} from "@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts";
import {
  WORKSPACE_CATALOG_LIMIT,
  WorkspaceCatalogPage,
  WorkspacePathSelect,
  type WorkspaceCatalogSearch,
  type WorkspaceCatalogSelect,
} from "@bigbud/contracts/server/rpc.workspaceAccess.ts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { parseSshExecutionTarget } from "../ssh/sshExecutionTarget.ts";
import type { WorkspaceDestinationSelection } from "./WorkspaceDestination.references.ts";
import type { WorkspaceDestinationResolver } from "./WorkspaceDestinationResolver.ts";
import type { WorkspaceTaskAccess } from "./WorkspaceTaskAccess.ts";
import type { Caller } from "./WorkspaceTaskAccess.types.ts";

type Access = typeof WorkspaceTaskAccess.Service;
type Resolver = typeof WorkspaceDestinationResolver.Service;
type Entry = Pick<ChatPathReferenceAttachment, "name" | "path" | "entryKind" | "workspace">;
type Choice = WorkspaceCatalogPage["choices"][number];
interface Held {
  readonly caller: Caller;
  readonly expires: number;
}
interface Pending extends Held {
  readonly query: string;
  readonly choice: Choice;
  readonly candidate: WorkspaceDestinationCandidate;
}
interface Reference extends Held {
  readonly entry: WorkspaceReferenceEntry;
  readonly selection: WorkspaceDestinationSelection;
  readonly resolver: Resolver;
  readonly admitted: Effect.Effect<boolean>;
}
interface Catalog {
  readonly choices: Map<string, Pending>;
  readonly references: Map<string, Reference>;
}
// Hosted by this backend incarnation. Search churn cannot evict pinned chips.
const catalogs = new WeakMap<Access["inspect"], Catalog>();
const same = (a: Caller, b: Caller) => a.backendId === b.backendId && a.threadId === b.threadId;
function store(access: Access) {
  let value = catalogs.get(access.inspect);
  if (!value) {
    value = { choices: new Map(), references: new Map() };
    catalogs.set(access.inspect, value);
  }
  return value;
}
function prune(map: Map<string, Held>, caller?: Caller) {
  const now = performance.now();
  for (const [id, held] of map)
    if (held.expires <= now || (caller && same(held.caller, caller))) map.delete(id);
}
export function clearWorkspaceCatalog(access: Access, caller: Caller) {
  const { choices, references } = store(access);
  prune(choices, caller);
  prune(references, caller);
}

const clean = (value: string, limit: number) =>
  value.length > 0 &&
  value.length <= limit &&
  value.trim() === value &&
  !/[\p{Cc}\p{Cf}]/u.test(value);
function display(candidate: WorkspaceDestinationCandidate): Choice | null {
  const { executionTargetId: target, workspaceRoot: path, title: name } = candidate;
  if (candidate.status !== "available" || !path || !clean(name, 255) || !clean(path, 4096))
    return null;
  const local = target === "local";
  const host = local ? "This computer" : parseSshExecutionTarget(target)?.host;
  if (!host || !clean(host, 245) || /[@\\/?#]/u.test(host)) return null;
  return { choiceId: randomUUID(), name, path, hostLabel: local ? host : `SSH · ${host}` };
}

export function makeWorkspaceCatalog(
  access: Access,
  resolver: Resolver,
  authorize: (caller: Caller, lookup: boolean) => Effect.Effect<boolean>,
) {
  const { choices, references } = store(access);
  const backendId = resolver.localOwner?.backendId;
  const search = Effect.fn("WorkspaceCatalog.search")(function* ({
    threadId,
    query,
  }: WorkspaceCatalogSearch) {
    if (!backendId || !threadId || query.length > 96) return null;
    const caller = { backendId, threadId };
    if (!(yield* authorize(caller, false))) return null;
    const result = yield* resolver.search(query.trim());
    if (result.status !== "candidates" || !(yield* authorize(caller, false))) return null;
    // Interleave both scopes so a long local catalog does not hide a matching host.
    const local: Pending[] = [],
      remote: Pending[] = [];
    const expires = performance.now() + 120000;
    for (const candidate of result.candidates) {
      const choice = display(candidate);
      if (choice)
        (candidate.executionTargetId === "local" ? local : remote).push({
          caller,
          query,
          choice,
          candidate,
          expires,
        });
    }
    const page: Choice[] = [];
    prune(choices, caller);
    for (let i = 0; i < WORKSPACE_CATALOG_LIMIT && page.length < WORKSPACE_CATALOG_LIMIT; i++) {
      for (const row of [local[i], remote[i]]) {
        if (!row || page.length === WORKSPACE_CATALOG_LIMIT) continue;
        if (choices.size >= 1024) choices.delete(choices.keys().next().value!);
        choices.set(row.choice.choiceId, row);
        page.push(row.choice);
      }
    }
    const response = {
      threadId,
      choices: page,
      truncated: result.truncated || local.length + remote.length > page.length,
    };
    return Schema.is(WorkspaceCatalogPage)(response) ? response : null;
  });

  const remember = Effect.fn("WorkspaceCatalog.remember")(function* (
    caller: Caller,
    entry: WorkspaceReferenceEntry,
    selection: WorkspaceDestinationSelection,
    project?: { title: string; root: string },
  ) {
    const id = entry.workspace.destinationId;
    const threadId = ThreadId.make(caller.threadId);
    prune(references);
    if (
      references.size >= 512 ||
      [...references.values()].filter((item) => same(item.caller, caller)).length >= 32
    )
      return null;
    if (!(yield* persistWorkspacePin(access, caller, entry, selection, project))) return null;
    references.set(id, {
      caller,
      entry: structuredClone(entry),
      selection,
      resolver,
      admitted: Effect.suspend(() => authorize(caller, true)),
      expires: performance.now() + 15 * 60 * 1000,
    });
    return { threadId, entry };
  });
  const selectProject = Effect.fn("WorkspaceCatalog.selectProject")(function* ({
    threadId,
    choiceId,
    worktreePath: tree,
    relativeFile,
  }: WorkspaceCatalogSelect) {
    if (!backendId) return null;
    const caller = { threadId, backendId };
    const held = choices.get(choiceId);
    if (
      !held ||
      !same(caller, held.caller) ||
      held.expires <= performance.now() ||
      !(yield* authorize(caller, false))
    )
      return null;
    if (choices.get(choiceId) !== held) return null;
    choices.delete(choiceId);
    const { candidate, choice } = held;
    // A project could be renamed, moved or re-targeted while the picker was open.
    // Recheck local records before requesting metadata from the chosen owner.
    const latest = yield* resolver.search(held.query.trim());
    if (
      latest.status !== "candidates" ||
      !latest.candidates.some((item) => isDeepStrictEqual(item, candidate))
    )
      return null;
    if (
      tree !== undefined &&
      (!clean(tree, 4096) ||
        !tree.startsWith("/") ||
        tree.includes("\\") ||
        tree
          .slice(1)
          .split("/")
          .some((p) => !p || p === "." || p === ".."))
    )
      return null;
    if (
      relativeFile !== undefined &&
      (!clean(relativeFile, 4096) || relativeFile.includes("\\") || relativeFile.startsWith("/"))
    )
      return null;
    const rootRequest = { projectId: candidate.projectId, ...(tree ? { worktreePath: tree } : {}) };
    const found = yield* resolver.resolve(rootRequest);
    if (found.status !== "resolved") return null;
    const id = `catalog:${randomUUID()}`;
    const base = found.destination;
    const {
      owner,
      canonicalRoot,
      rootIdentity,
      leafIdentity,
      projectId,
      scope,
      suffix,
      worktreePath,
    } = base;
    if (
      owner.backendId !== backendId ||
      owner.executionTargetId !== candidate.executionTargetId ||
      projectId !== candidate.projectId ||
      canonicalRoot !== (tree ?? choice.path) ||
      !rootIdentity ||
      leafIdentity !== rootIdentity ||
      worktreePath !== tree ||
      scope !== "subtree" ||
      suffix.length ||
      base.revision !== owner.bindingRevision
    )
      return null;
    if (
      relativeFile &&
      (!isWorkspaceDestinationEntry(base, relativeFile) || !(yield* authorize(caller, false)))
    )
      return null;
    const request = relativeFile
      ? { ...rootRequest, file: { relative: relativeFile, base } }
      : rootRequest;
    const chosen = relativeFile ? yield* resolver.resolve(request) : found;
    if (
      chosen.status !== "resolved" ||
      !chosen.destination.leafIdentity ||
      !isDeepStrictEqual(chosen.destination.owner, owner) ||
      chosen.destination.projectId !== projectId ||
      chosen.destination.worktreePath !== tree ||
      chosen.destination.scope !== (relativeFile ? "file" : "subtree")
    )
      return null;
    const destination = { ...chosen.destination, id: WorkspaceDestination.fields.id.make(id) };
    const paths = destinationPaths(owner.platform);
    const path = relativeFile ? paths.join(canonicalRoot, relativeFile) : canonicalRoot;
    if (relativeFile && paths.join(destination.canonicalRoot, ...destination.suffix) !== path)
      return null;
    const entry: WorkspaceReferenceEntry = {
      workspace: {
        destinationId: id,
        hostId: owner.hostIdentity,
        hostLabel: choice.hostLabel,
        kind: tree ? "worktree" : relativeFile ? "path" : "project",
      },
      name: relativeFile ? paths.basename(relativeFile) : choice.name,
      path,
      entryKind: relativeFile ? "file" : "directory",
    };
    if (
      !Schema.is(WorkspaceReferenceEntry)(entry) ||
      held.expires <= performance.now() ||
      !(yield* authorize(caller, false))
    )
      return null;
    return yield* remember(
      caller,
      entry,
      { request, destination },
      { title: candidate.title, root: choice.path },
    );
  });
  const selectPath = Effect.fn("WorkspaceCatalog.selectPath")(
    function* (input: WorkspacePathSelect) {
      if (
        !backendId ||
        Schema.decodeUnknownOption(WorkspacePathSelect, { onExcessProperty: "error" })(input)
          ._tag === "None"
      )
        return null;
      const { threadId, path, entryKind, target } = input;
      const caller = { backendId, threadId };
      if (
        path === "/" ||
        !clean(path, 4096) ||
        destinationPath(path, "darwin") !== path ||
        !(yield* authorize(caller, false))
      )
        return null;
      const scope = entryKind === "file" ? ("file" as const) : ("subtree" as const);
      const request = {
        path,
        scope,
        target: target.type === "local" ? { executionTargetId: "local" } : { alias: target.alias },
      };
      const owner = yield* resolver.resolveOwner(request.target);
      if (
        owner.backendId !== backendId ||
        owner.platform === "win32" ||
        (target.type === "local") !== (owner.executionTargetId === "local")
      )
        return null;
      const paths = destinationPaths(owner.platform);
      const found = yield* resolver.resolve(request);
      if (
        found.status !== "resolved" ||
        !isDeepStrictEqual(owner, found.destination.owner) ||
        found.destination.scope !== scope ||
        !found.destination.leafIdentity ||
        paths.join(found.destination.canonicalRoot, ...found.destination.suffix) !== path ||
        !(yield* authorize(caller, false))
      )
        return null;
      const id = `catalog:${randomUUID()}`;
      const destination = { ...found.destination, id: WorkspaceDestination.fields.id.make(id) };
      const entry: WorkspaceReferenceEntry = {
        path,
        entryKind,
        name: paths.basename(path),
        workspace: {
          destinationId: id,
          hostId: owner.hostIdentity,
          hostLabel: target.type === "local" ? "This computer" : `SSH · ${target.alias}`,
          kind: "path",
        },
      };
      if (!Schema.is(WorkspaceReferenceEntry)(entry)) return null;
      return yield* remember(caller, entry, { request, destination });
    },
    Effect.orElseSucceed(() => null),
  );
  return { search, selectProject, selectPath };
}

/** Resolve only the exact displayed entry. A chip is metadata, never a project grant. */
export const lookupWorkspaceCatalogReference = Effect.fn("WorkspaceCatalog.lookup")(function* (
  access: Access,
  caller: Caller,
  reference: Entry,
) {
  const id = reference.workspace?.destinationId;
  if (!id?.startsWith("catalog:")) return null;
  const { references } = store(access);
  const held = references.get(id);
  if (hasWorkspacePins(access)) {
    const entry = {
      name: reference.name,
      path: reference.path,
      entryKind: reference.entryKind,
      workspace: reference.workspace,
    };
    if (
      !Schema.is(WorkspaceReferenceEntry)(entry) ||
      (held && (!same(held.caller, caller) || !(yield* held.admitted)))
    )
      return null;
    // Memory expiry, restart and reconnect all take the same durable path: the
    // owner may rotate its connection generation, never its identity or the leaf.
    const restored = yield* restoreWorkspacePin(access, caller, entry);
    return restored && (!held || (yield* held.admitted)) ? restored : null;
  }
  if (
    !held ||
    !same(held.caller, caller) ||
    held.expires <= performance.now() ||
    !isDeepStrictEqual(held.entry, {
      name: reference.name,
      path: reference.path,
      entryKind: reference.entryKind,
      workspace: reference.workspace,
    }) ||
    !(yield* held.admitted)
  )
    return null;
  const { request, destination } = held.selection;
  const result = yield* held.resolver.revalidate(request, destination);
  if (
    result.status !== "resolved" ||
    !isDeepStrictEqual(result.destination, destination) ||
    !(yield* held.admitted) ||
    references.get(id) !== held ||
    held.expires <= performance.now()
  )
    return null;
  return structuredClone(held.selection);
});
