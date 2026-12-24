import type { WorkspaceTaskAccess } from "./WorkspaceTaskAccess.ts";
import type { Grant } from "./WorkspaceTaskAccess.types.ts";
import type { WorkspaceUserSegment } from "./WorkspaceTaskIntent.provenance.ts";
import { resolveLiteral, taskSelection } from "./WorkspaceRequest.ts";
import { workspaceTurnResolver } from "./WorkspaceTurn.references.ts";
import { restoreWorkspaceOption } from "./WorkspaceContinuity.ts";
import { isAbsolute } from "node:path";
import { isDeepStrictEqual } from "node:util";
import * as Effect from "effect/Effect";
import type { CodexRemoteHome } from "../codex/codexAppServerManager.isolation.home.ts";
import {
  ensureOrchestrationProjectState,
  type OrchestrationEngineShape,
} from "../orchestration/Services/OrchestrationEngine.ts";
import { isRemoteAgentExecutionTarget } from "../remote-agent/remoteAgentTransport.ts";
import type { WorkspaceReaderConnection } from "./WorkspaceAgentReader.ts";
import { destinationPath } from "./WorkspaceDestination.paths.ts";
import type { WorkspaceDestinationSelection } from "./WorkspaceDestination.references.ts";
import type { WorkspaceDestinationResolver } from "./WorkspaceDestinationResolver.ts";
import type { WorkspaceTargetSpan } from "./WorkspaceTaskIntent.ts";
import { restoreWorkerWorktree, workerWorktreeBase } from "./WorkspaceWorker.worktree.ts";

export interface WorkerTarget {
  readonly model: string;
  readonly cwd: string;
  readonly remoteHome?: CodexRemoteHome;
}

const denied = () => Effect.fail(new Error("Worker target authorization unavailable."));

// A managed project is a workspace location, not authority to execute a remote provider.
// The resolver has already validated the exact project, host selector and file together.
export const pinWorkerTarget = Effect.fn("WorkspaceWorker.pinTarget")(function* (
  engine: OrchestrationEngineShape,
  resolver: typeof WorkspaceDestinationResolver.Service,
  selection: WorkspaceDestinationSelection,
  span: WorkspaceTargetSpan,
  fallback: Pick<WorkerTarget, "model" | "cwd"> | null,
) {
  const { request, destination } = selection;
  const { projectId, owner, leafIdentity } = destination;
  const local = resolver.localOwner;
  const tree = workerWorktreeBase(selection, span);
  if (
    !local ||
    owner.backendId !== local.backendId ||
    !leafIdentity ||
    (destination.scope === "subtree" &&
      (!projectId ||
        destination.suffix.length ||
        destination.rootIdentity !== leafIdentity ||
        !("projectId" in request) ||
        request.file ||
        span.relative)) ||
    ((destination.worktreePath !== undefined ||
      span.worktreePath !== undefined ||
      ("projectId" in request && request.worktreePath !== undefined)) &&
      !tree)
  )
    return null;
  const id = owner.executionTargetId;
  let reader: WorkspaceReaderConnection | undefined;
  let remoteHome: CodexRemoteHome | undefined;
  let binding: string | undefined;
  if (id === "local") {
    if (
      (span.host && span.host.toLowerCase() !== "this computer") ||
      !isDeepStrictEqual(owner, local)
    )
      return null;
  } else {
    if (!isRemoteAgentExecutionTarget(id) || owner.platform !== "linux") return null;
    if (!projectId) {
      // A disposable inspection keeps the caller's organizational home and
      // model. Pin only the exact file; no ambient access to its directory.
      if (
        !span.host ||
        !("target" in request) ||
        !("alias" in request.target) ||
        request.target.alias !== span.host ||
        request.path !== span.literal ||
        request.scope !== "file" ||
        destination.scope !== "file" ||
        destination.suffix.length !== 1 ||
        destinationPath(destination.canonicalRoot, "linux") !== destination.canonicalRoot
      )
        return null;
      remoteHome = { executionTargetId: id, cwd: destination.canonicalRoot };
      binding = JSON.stringify([
        "file",
        id,
        destination.canonicalRoot,
        destination.rootIdentity,
        leafIdentity,
      ]);
    } else {
      if (
        !("projectId" in request) ||
        request.projectId !== projectId ||
        request.worktreePath !== destination.worktreePath ||
        (destination.scope === "file" &&
          (!request.file || !span.relative || request.file.relative !== span.relative)) ||
        request.hostAlias !== span.host
      )
        return null;
      const base = request.file?.base ?? destination;
      if (
        base.projectId !== projectId ||
        base.scope !== "subtree" ||
        base.suffix.length ||
        base.worktreePath !== destination.worktreePath ||
        !base.leafIdentity ||
        !isDeepStrictEqual(base.owner, owner) ||
        destinationPath(base.canonicalRoot, "linux") !== base.canonicalRoot
      )
        return null;
      remoteHome = { executionTargetId: id, cwd: base.canonicalRoot };
      binding = JSON.stringify([
        projectId,
        id,
        base.canonicalRoot,
        base.rootIdentity,
        base.leafIdentity,
      ]);
    }
    reader = resolver.currentRemote(id);
    if (
      !reader ||
      reader.transport !== "remote-agent" ||
      !reader.agentEpoch ||
      !isDeepStrictEqual(reader.owner, owner)
    )
      return null;
  }
  const current = () => {
    if (!reader) return id === "local";
    const live = resolver.currentRemote(id);
    return (
      !!live &&
      live.transport === "remote-agent" &&
      live.connection === reader.connection &&
      live.agentEpoch === reader.agentEpoch &&
      isDeepStrictEqual(live.owner, owner) &&
      ["workspace.scoped-only", "workspace.scoped-metadata", "workspace.scoped-read"].every((cap) =>
        live.connection.supportsCapability(cap),
      )
    );
  };
  const resolve = Effect.gen(function* () {
    if (!projectId) {
      if (!fallback) return null;
      return remoteHome
        ? { model: fallback.model, cwd: remoteHome.cwd, remoteHome }
        : { model: fallback.model, cwd: fallback.cwd };
    }
    const project = yield* ensureOrchestrationProjectState(engine, projectId);
    const model = project?.defaultModelSelection;
    if (
      !project ||
      project.id !== projectId ||
      !project.workspaceRoot ||
      project.deletedAt ||
      project.deletingAt ||
      (project.providerRuntimeExecutionTargetId ?? project.executionTargetId ?? "local") !==
        "local" ||
      (project.workspaceExecutionTargetId ?? project.executionTargetId ?? "local") !== id ||
      model?.provider !== "codex" ||
      !model.model.trim() ||
      (model.options && Object.keys(model.options).length)
    )
      return null;
    if (tree) {
      const registeredRoot = destinationPath(project.workspaceRoot, owner.platform);
      if (!registeredRoot || registeredRoot === tree.canonicalRoot) return null;
      return {
        cwd: tree.canonicalRoot,
        model: model.model,
        ...(remoteHome ? { remoteHome } : {}),
        worktreeBinding: JSON.stringify([
          "worktree",
          projectId,
          project.createdAt,
          model.model,
          registeredRoot,
          tree.canonicalRoot,
          tree.rootIdentity,
        ]),
      };
    }
    if (remoteHome) {
      if (destinationPath(project.workspaceRoot, "linux") !== remoteHome.cwd) return null;
      return { model: model.model, cwd: remoteHome.cwd, remoteHome };
    }
    if (destination.scope === "subtree" && destination.canonicalRoot !== project.workspaceRoot)
      return null;
    return isAbsolute(project.workspaceRoot)
      ? { model: model.model, cwd: project.workspaceRoot }
      : null;
  });
  const pinned: (WorkerTarget & { readonly worktreeBinding?: string }) | null = yield* resolve;
  if (!pinned?.cwd || !current()) return null;
  const { worktreeBinding, ...target } = pinned;
  const verify = Effect.gen(function* () {
    if (!current() || !isDeepStrictEqual(yield* resolve, pinned)) return yield* denied();
    // Revalidating a project file also probes the pinned base identity before the leaf.
    const checked = yield* resolver.revalidate(request, destination);
    if (
      checked.status !== "resolved" ||
      ((reader || tree) && !isDeepStrictEqual(checked.destination, destination)) ||
      !current()
    )
      return yield* denied();
  });
  if (reader || tree) yield* verify;
  return { target, verify, current, reader, binding: worktreeBinding ?? binding };
});

// A catalog chip can select a target but cannot create or change an assignment.
// Once reserved, the slot and the original verified clause bind the immutable
// project even after the draft selection has expired. Never choose by name again.
export const resolveWorkerSelection = Effect.fn("resolveWorkerSelection")(function* (
  resolver: typeof WorkspaceDestinationResolver.Service,
  access: typeof WorkspaceTaskAccess.Service,
  span: WorkspaceTargetSpan,
  origin: WorkspaceUserSegment,
  prior: Grant | undefined,
) {
  if (span.worktreePath && origin.references?.length) return null;
  if (prior && (span.worktreePath || prior.destination.worktreePath))
    return yield* restoreWorkerWorktree(resolver, span, prior);
  const chips = origin.references?.filter((ref) =>
    ref.workspace?.destinationId.startsWith("catalog:"),
  );
  if (!chips?.length) return yield* resolveLiteral(resolver, span, origin);
  const chip = chips[0];
  if (
    !resolver.localOwner ||
    chips.length !== 1 ||
    origin.references?.length !== 1 ||
    !chip ||
    span.host ||
    span.worktreePath ||
    (chip.name !== span.literal && !/^(?:the )?attached project$/iu.test(span.literal))
  )
    return null;
  if (prior) {
    if (
      !prior.destination.projectId ||
      prior.destination.owner.hostIdentity !== chip.workspace?.hostId
    )
      return null;
    const restored = yield* restoreWorkspaceOption(resolver, {
      ...prior,
      operation: prior.destination.scope === "file" ? "inspect" : "browse",
    });
    if (!restored || !("projectId" in restored.request)) return null;
    const file = "file" in restored.request ? restored.request.file : undefined;
    if (
      (file?.base ?? restored.destination).canonicalRoot !== chip.path ||
      span.relative !== file?.relative
    )
      return null;
    return restored;
  }
  const scoped = yield* workspaceTurnResolver(
    resolver,
    access,
    { backendId: resolver.localOwner.backendId, threadId: origin.threadId },
    [origin],
  );
  const selected = scoped ? yield* resolveLiteral(scoped, span, origin) : null;
  return selected ? taskSelection(selected) : null;
});
