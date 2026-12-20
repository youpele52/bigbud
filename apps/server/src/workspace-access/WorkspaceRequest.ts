import { randomUUID } from "node:crypto";
import { WorkspaceDestination } from "@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts";
import { inspectProjectSet } from "./WorkspaceProjectSet.ts";
import { LOCAL_EXECUTION_TARGET_ID } from "@bigbud/contracts/core/baseSchemas.ts";
import type { OrchestrationEvent } from "@bigbud/contracts/orchestration/orchestration.events.ts";
import * as Effect from "effect/Effect";
import { sameWorkspaceDestination, workspaceScopesOverlap } from "./WorkspaceDestination.paths.ts";
import type { WorkspaceDestinationSelection } from "./WorkspaceDestination.references.ts";
import type {
  WorkspaceDestinationRequest,
  WorkspaceDestinationResolver,
} from "./WorkspaceDestinationResolver.ts";
import {
  interpretWorkspaceRequest,
  workspaceFollowUp,
  type WorkspaceTargetSpan,
} from "./WorkspaceTaskIntent.ts";
import {
  workspaceUserSegments,
  type WorkspaceUserSegment,
} from "./WorkspaceTaskIntent.provenance.ts";
import type { WorkspaceTaskAccess } from "./WorkspaceTaskAccess.ts";
import type { Grant, Turn, PendingTurn } from "./WorkspaceTaskAccess.types.ts";

type Resolver = typeof WorkspaceDestinationResolver.Service;
type Access = typeof WorkspaceTaskAccess.Service;

// Do not turn a short-lived composer token into a permanent grant ID.
export function taskSelection(selection: WorkspaceDestinationSelection) {
  if (!selection.destination.id.startsWith("catalog:")) return selection;
  return {
    ...selection,
    destination: {
      ...selection.destination,
      id: WorkspaceDestination.fields.id.make(randomUUID()),
    },
  };
}

export const resolveLiteral = Effect.fn("WorkspaceRequest.resolveLiteral")(function* (
  resolver: Resolver,
  span: WorkspaceTargetSpan,
  origin: WorkspaceUserSegment,
  scope: "subtree" | "file" = "file",
) {
  const { literal, host } = span;
  if (origin.text.slice(span.start, span.end) !== literal) return null;
  const references = origin.references ?? [];
  if (span.relative || span.worktreePath) {
    const attached = references.filter((r) => r.workspace);
    const candidates = attached.filter(
      (r) =>
        r.entryKind === "directory" &&
        (r.name === literal || /^(?:the )?attached (?:project|folder|worktree)$/iu.test(literal)),
    );
    if (attached.length && (candidates.length !== 1 || host || span.worktreePath)) return null;
    const project = candidates[0]
      ? yield* resolver.resolveReference(candidates[0])
      : yield* resolver.resolveProjectAlias(literal, host, span.worktreePath);
    if (!project || !("projectId" in project.request)) return null;
    if (!span.relative) return project;
    const request = {
      ...project.request,
      file: { relative: span.relative, base: project.destination },
    };
    const result = yield* resolver.resolve(request);
    return result.status === "resolved" ? { request, destination: result.destination } : null;
  }
  if (/^(?:the )?attached (?:file|folder|project|worktree)$/iu.test(literal)) {
    const [reference] = references;
    if (
      host ||
      references.length !== 1 ||
      !reference?.workspace ||
      /file$/iu.test(literal) !== (reference.entryKind === "file") ||
      (/worktree$/iu.test(literal) && reference.workspace.kind !== "worktree") ||
      (/project$/iu.test(literal) && reference.workspace.kind !== "project")
    )
      return null;
    return yield* resolver.resolveReference(reference);
  }
  // A stale or forged attached path must never be retried on the local backend.
  const matches = references.filter(
    (item) => item.workspace && (item.path === literal || item.name === literal),
  );
  if (matches.length)
    return matches.length === 1 && !host ? yield* resolver.resolveReference(matches[0]!) : null;
  if (!/^(?:\/|[a-z]:[\\/])/iu.test(literal))
    return yield* resolver.resolveProjectAlias(literal, host);
  const request: WorkspaceDestinationRequest = {
    path: literal,
    scope,
    target:
      host && host.toLowerCase() !== "this computer"
        ? { alias: host }
        : { executionTargetId: LOCAL_EXECUTION_TARGET_ID },
  };
  const found = yield* resolver.resolve(request);
  return found.status === "resolved" ? { request, destination: found.destination } : null;
});

export interface WorkspaceStart extends Turn {
  readonly backendId: string;
  readonly start: Extract<OrchestrationEvent, { type: "thread.turn-start-requested" }>;
  readonly history: readonly OrchestrationEvent[];
}
export interface WorkspaceFileAdmission extends Turn {
  readonly kind: "admitted";
  readonly task: PendingTurn;
  readonly handle: string;
  readonly selected: readonly WorkspaceDestinationSelection[];
}
const unavailable = { kind: "unavailable" } as const;
const clarify = { kind: "clarify", reason: "destination" } as const;

/** A bounded file-route admission. Transfers and delegation never fall through to direct access. */
export const admitWorkspaceFiles = Effect.fn("WorkspaceRequest.admitFiles")(function* (
  access: Access,
  resolver: Resolver,
  input: WorkspaceStart,
  prior?: Pick<WorkspaceFileAdmission, "selected"> & { readonly task: Omit<PendingTurn, "handle"> },
  qualified?: (grant: Grant) => boolean,
) {
  const origins = workspaceUserSegments(input.start, input.history);
  const [origin] = origins;
  if (!origin || origins.length > 5) return unavailable;
  const { backendId, sessionEpoch, turnId } = input;
  const { threadId } = origin;
  const projects =
    origins.length === 1 ? yield* inspectProjectSet(resolver, origin, backendId, qualified) : null;
  if (projects) {
    if (projects.kind === "narrow") return projects;
    const { selected, unavailable: skipped } = projects;
    if (!selected.length) return { kind: "unavailable-set" as const, skipped };
    const grants = selected.map(({ destination }) => ({ destination, operation: "browse" }));
    const task = yield* access.admit({
      kind: "new",
      backendId,
      threadId,
      turnId,
      sessionEpoch,
      origin,
      grants,
    });
    return task.handle
      ? {
          kind: "admitted" as const,
          task,
          selected,
          handle: task.handle,
          turnId,
          sessionEpoch,
          skipped,
        }
      : unavailable;
  }
  const follow = prior && workspaceFollowUp(origin.text);
  const intent = follow ? { kind: "continue" as const, origin } : interpretWorkspaceRequest(origin);
  if (intent.kind === "clarify") return intent;
  // Preserve the original boundaries of a queue flush. A partial instruction in
  // one message can never borrow an action, attachment or target from another.
  const parsed = [intent, ...origins.slice(1).map(interpretWorkspaceRequest)];
  if (
    parsed.length > 1 &&
    parsed.some(
      (item) =>
        item.kind !== "new" || item.clauses.some((c) => c.workers || c.action !== "inspect"),
    )
  )
    return clarify;
  const context = {
    backendId,
    sessionEpoch,
    turnId,
    threadId,
    origin,
    additionalOrigins: origins.slice(1),
  };
  if (intent.kind !== "new") {
    if (
      !prior ||
      prior.task.backendId !== backendId ||
      prior.task.threadId !== threadId ||
      (origin.references?.length &&
        (origin.references.length !== 1 || !origin.references[0]?.workspace))
    )
      return { kind: "clarify" as const, reason: "continuity" as const };
    if (intent.kind === "close") {
      yield* access.transition(prior.task, "completed");
      return { kind: "closed" as const };
    }
    const ref = origin.references?.[0];
    const resolved = ref ? yield* resolver.resolveReference(ref) : undefined;
    if (ref && !resolved) return clarify;
    const selected = resolved ? [resolved] : prior.selected;
    const ids = new Set(selected.map((s) => s.destination.id));
    const grants = prior.task.grants.filter((g) => ids.has(g.destination.id));
    if (!grants.length || (qualified && !grants.every(qualified))) return unavailable;
    if (
      follow &&
      /that file/iu.test(origin.text) &&
      selected.some((e) => e.destination.scope !== "file")
    )
      return clarify;
    if (
      follow &&
      /that project/iu.test(origin.text) &&
      selected.some((e) => e.destination.scope !== "subtree" || !e.destination.projectId)
    )
      return clarify;
    if (
      follow === "edit" &&
      selected.some(
        (e) =>
          !grants.some(
            (g) =>
              g.destination.id === e.destination.id && ["propose", "review"].includes(g.operation),
          ),
      )
    )
      return clarify;
    const narrowed =
      follow === "inspect"
        ? grants.flatMap((g) =>
            g.operation === "review"
              ? [{ destination: g.destination, operation: "browse" }]
              : ["inspect", "browse"].includes(g.operation)
                ? [g]
                : [],
          )
        : grants;
    if (selected.some((e) => !narrowed.some((g) => g.destination.id === e.destination.id)))
      return clarify;
    if (selected.length > 1) {
      const options = narrowed.filter(
        (g) =>
          g.operation !== "inspect" ||
          !narrowed.some(
            (other) => other.destination.id === g.destination.id && other.operation === "propose",
          ),
      );
      if (
        options.length !== selected.length ||
        options.length > 16 ||
        options.some((g) => !["inspect", "propose", "review", "browse"].includes(g.operation))
      )
        return clarify;
      yield* access.admit({
        ...context,
        kind: "continue",
        askWhich: true,
        taskId: prior.task.taskId,
        revision: prior.task.revision,
        grants: options,
      });
      return { kind: "which" as const };
    }
    for (const entry of selected) {
      const verified = yield* resolver.revalidate(entry.request, entry.destination);
      if (verified.status === "offline") return { kind: "offline" as const };
      if (verified.status !== "resolved") return clarify;
    }
    const task = yield* access.admit({
      ...context,
      kind: "continue",
      taskId: prior.task.taskId,
      revision: prior.task.revision,
      grants: narrowed,
    });
    return task.handle
      ? {
          kind: "admitted" as const,
          task,
          handle: task.handle,
          selected,
          sessionEpoch,
          turnId,
        }
      : unavailable;
  }
  const selected: WorkspaceDestinationSelection[] = [];
  const grants: Grant[] = [];
  const restrictions: Grant["destination"][] = [];
  const changes: Grant["destination"][] = [];
  const clauses = parsed.flatMap((item) =>
    item.kind === "new" ? item.clauses.map((clause) => ({ clause, source: item.origin })) : [],
  );
  if (clauses.length > 8) return clarify;
  for (const { clause, source } of clauses) {
    if (clause.workers || clause.action === "copy" || clause.action === "move") return unavailable;
    for (const target of clause.targets) {
      let selection = yield* resolveLiteral(
        resolver,
        target,
        source,
        clause.action === "list" || target.folder ? "subtree" : "file",
      );
      if (!selection || selection.destination.owner.backendId !== backendId) return clarify;
      selection = taskSelection(selection);
      const { destination } = selection;
      // An ordinary comparison is not an explicit prohibition. Never let a later
      // clause (or an earlier one under a different alias) erase a prohibition.
      if (clause.readOnly) restrictions.push(destination);
      if (clause.action === "edit" || clause.action === "create") changes.push(destination);
      if (
        restrictions.some((scope) =>
          changes.some((change) => workspaceScopesOverlap(scope, change)),
        )
      )
        return { kind: "clarify" as const, reason: "conflict" as const };
      if (clause.action === "create") {
        if (
          destination.scope !== "file" ||
          destination.leafIdentity !== null ||
          destination.suffix.length !== 1 ||
          selected.some((item) => sameWorkspaceDestination(item.destination, destination))
        )
          return clarify;
        selected.push(selection);
        grants.push({ destination, operation: "create" });
        continue;
      }
      if (!destination.leafIdentity) return unavailable;
      const existing = selected.find((item) =>
        sameWorkspaceDestination(item.destination, destination),
      );
      if (!existing) selected.push(selection);
      const resolved = existing?.destination ?? destination;
      if (clause.action === "list") {
        if (resolved.scope !== "subtree" || resolved.suffix.length) return clarify;
        grants.push({ destination: resolved, operation: "list" });
        continue;
      }
      if (resolved.scope !== "file") {
        if (clause.action !== "inspect" && clause.action !== "edit") return unavailable;
        const operation = clause.action === "edit" ? "review" : "browse";
        if (operation === "review") {
          const priorBrowse = grants.findIndex(
            (g) => g.destination.id === resolved.id && g.operation === "browse",
          );
          if (priorBrowse >= 0) grants.splice(priorBrowse, 1);
        }
        if (
          !grants.some(
            (g) =>
              g.destination.id === resolved.id &&
              (g.operation === operation || g.operation === "review"),
          )
        )
          grants.push({ destination: resolved, operation });
        continue;
      }
      if (!existing) grants.push({ destination: resolved, operation: "inspect" });
      if (clause.action === "edit") {
        const edit = { destination: resolved, operation: "edit" };
        grants.push(
          qualified && !qualified(edit) ? { destination: resolved, operation: "propose" } : edit,
        );
      }
    }
  }
  if (qualified && !grants.every(qualified)) return unavailable;
  const task = yield* access.admit({ ...context, kind: "new", grants });
  return task.handle
    ? { kind: "admitted" as const, task, handle: task.handle, selected, sessionEpoch, turnId }
    : unavailable;
});
