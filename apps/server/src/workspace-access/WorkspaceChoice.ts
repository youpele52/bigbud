import type { WorkspaceReaderConnection } from "./WorkspaceAgentReader.ts";
import { choicePrefix } from "./WorkspaceChoice.store.ts";
import { restoreWorkspaceOption } from "./WorkspaceContinuity.ts";

import type { WorkspaceAccessAnswer } from "@bigbud/contracts/orchestration/orchestration.workspaceAccess.ts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  OrchestrationEngineService,
  type OrchestrationEngineShape,
} from "../orchestration/Services/OrchestrationEngine.ts";
import { WorkspaceAccessAnswerAdmission } from "./WorkspaceAccessView.runtime.ts";
import type { WorkspaceAnswerContext } from "./WorkspaceAccessView.ts";
import { WorkspaceDestinationResolver } from "./WorkspaceDestinationResolver.ts";
import type { WorkspaceDestinationSelection } from "./WorkspaceDestination.references.ts";
import { destinationPaths, sameWorkspaceDestination } from "./WorkspaceDestination.paths.ts";
import {
  taskSelection,
  type WorkspaceStart,
  type WorkspaceFileAdmission,
} from "./WorkspaceRequest.ts";
import { WorkspaceTaskAccess } from "./WorkspaceTaskAccess.ts";
import { deny } from "./WorkspaceTaskAccess.store.ts";
import type { Grant, Task } from "./WorkspaceTaskAccess.types.ts";
import { interpretWorkspaceRequest } from "./WorkspaceTaskIntent.ts";
import { workspaceUserSegments } from "./WorkspaceTaskIntent.provenance.ts";

type Access = typeof WorkspaceTaskAccess.Service;
type Resolver = typeof WorkspaceDestinationResolver.Service;
type Answer = WorkspaceAccessAnswer & { readonly backendId: string };
function choiceText({ destination, operation }: Grant) {
  const { owner, canonicalRoot, suffix } = destination;
  const path = destinationPaths(owner.platform).join(canonicalRoot, ...suffix);
  return `Workspace choice: ${["inspect", "browse"].includes(operation) ? "inspect" : "propose edits in"} ${JSON.stringify(path)} on ${owner.executionTargetId === "local" ? "this computer" : JSON.stringify(owner.hostIdentity)}.`;
}

export const resolveWorkspaceChoice = restoreWorkspaceOption;

/** Only exact duplicate names or explicitly referenced alternatives, never fuzzy matches. */
export const askWorkspaceChoice = Effect.fn("askWorkspaceChoice")(function* (
  access: Access,
  resolver: Resolver,
  start: WorkspaceStart,
) {
  const origins = workspaceUserSegments(start.start, start.history);
  if (origins.length !== 1 || !origins[0]) return false;
  const origin = origins[0];
  const parsed = interpretWorkspaceRequest(origin);
  if (parsed.kind !== "new" || parsed.clauses.length !== 1) return false;
  const clause = parsed.clauses[0];
  const span = clause?.targets[0];
  if (
    !clause ||
    clause.workers ||
    clause.targets.length !== 1 ||
    !span ||
    /[\\/]/u.test(span.literal) ||
    span.host ||
    span.worktreePath ||
    !["inspect", "edit"].includes(clause.action)
  )
    return false;
  const choices: Grant[] = [];
  if (origin.references?.length) {
    // Never use a negative mention, incidental chip or display path as proof.
    if (
      span.relative ||
      origin.references.length < 2 ||
      origin.references.length > 8 ||
      !/^(?:the )?attached (?:file|project|folder|worktree)$/iu.test(span.literal)
    )
      return false;
    const file = /file$/iu.test(span.literal);
    for (const ref of origin.references) {
      if (
        !ref.workspace?.destinationId.startsWith("catalog:") ||
        (ref.entryKind === "file") !== file ||
        (/project$/iu.test(span.literal) && ref.workspace.kind !== "project") ||
        (/worktree$/iu.test(span.literal) && ref.workspace.kind !== "worktree")
      )
        return false;
      const verified = yield* resolver.resolveReference(ref);
      if (
        !verified ||
        !verified.destination.leafIdentity ||
        verified.destination.owner.backendId !== start.backendId ||
        choices.some((c) => sameWorkspaceDestination(c.destination, verified.destination))
      )
        return false;
      const { destination } = taskSelection(verified);
      choices.push({
        destination,
        operation: file
          ? clause.action === "edit"
            ? "propose"
            : "inspect"
          : clause.action === "edit"
            ? "review"
            : "browse",
      });
    }
  } else {
    const list = yield* resolver.search(span.literal);
    if (list.status !== "candidates" || list.truncated) return false;
    const exact = list.candidates.filter(
      (c) => c.title.toLowerCase() === span.literal.toLowerCase(),
    );
    if (exact.length < 2 || exact.length > 8) return false;

    for (const candidate of exact) {
      const { projectId } = candidate;
      if (candidate.status !== "available") return false;
      const root = yield* resolver.resolve({ projectId });
      if (
        root.status !== "resolved" ||
        root.destination.owner.executionTargetId !== candidate.executionTargetId ||
        root.destination.owner.backendId !== start.backendId ||
        root.destination.canonicalRoot !== candidate.workspaceRoot
      )
        return false;
      if (!span.relative) {
        choices.push({
          operation: clause.action === "edit" ? "review" : "browse",
          destination: root.destination,
        });
        continue;
      }
      const file = yield* resolver.resolve({
        projectId,
        file: { relative: span.relative, base: root.destination },
      });
      if (
        file.status !== "resolved" ||
        !file.destination.leafIdentity ||
        file.destination.owner.backendId !== start.backendId
      )
        return false;
      choices.push({
        operation: clause.action === "edit" ? "propose" : "inspect",
        destination: file.destination,
      });
    }
  }
  yield* access.admit({
    kind: "question",
    backendId: start.backendId,
    sessionEpoch: start.sessionEpoch,
    turnId: start.turnId,
    threadId: origin.threadId,
    origin,
    grants: choices,
  });
  return true;
});

export function workspaceChoiceContext(
  access: Access,
  resolver: Resolver,
  engine: Pick<OrchestrationEngineShape, "dispatch" | "getCommandOutcome">,
  input: Answer,
): WorkspaceAnswerContext {
  return {
    revalidate: (choice) =>
      Effect.map(resolveWorkspaceChoice(resolver, choice), (fresh) => (fresh ? choice : null)),
    submit: Effect.fn("workspaceChoice.submit")(function* (grant: Grant) {
      const { operation } = grant;
      if (!["inspect", "propose", "review", "browse"].includes(operation))
        return yield* deny("unsupported choice");
      const row = yield* access.choices.reserve({ ...input, challengeId: input.questionId }, grant);
      const { commandId, messageId, createdAt } = row;
      const text = choiceText(grant);
      yield* engine
        .dispatch({
          type: "thread.message.submit",
          threadId: input.threadId,
          message: { messageId, text },
          commandId,
          delivery: "auto",
          createdAt,
          originSegments: [
            { kind: "ordinaryUser", actor: "user", text, sourceThreads: [], verified: true },
          ],
        })
        .pipe(
          Effect.catch(() =>
            Effect.gen(function* () {
              // Only a definitive rejection can release this ID. Unknown or interrupted
              // dispatches must retry the same command, never enqueue a second one.
              const outcome = engine.getCommandOutcome
                ? yield* engine.getCommandOutcome(commandId)
                : null;
              if (outcome?.status === "accepted") return;
              if (outcome?.status === "rejected") yield* access.choices.rejected(row);
              return yield* deny("Could not submit the workspace choice.");
            }),
          ),
        );
      yield* access.choices.submitted(row);
    }),
  };
}

export const consumeWorkspaceChoice = Effect.fn("consumeWorkspaceChoice")(function* (
  access: Access,
  resolver: Resolver,
  start: WorkspaceStart,
  previous: Task | undefined,
  ready?: (grant: Grant) => Effect.Effect<boolean>,
) {
  if (previous?.status !== "pending" || !previous.challengeId) return null;
  const segments = workspaceUserSegments(start.start, start.history);
  const [origin] = segments;
  if (
    segments.length !== 1 ||
    !origin ||
    !origin.commandId.startsWith(choicePrefix) ||
    origin.references?.length ||
    origin.threadId !== previous.threadId ||
    start.backendId !== previous.backendId
  )
    return null;
  const ref = { ...previous, challengeId: previous.challengeId };
  const choice = yield* access.choices.lookup(ref);
  if (
    !choice ||
    (choice.deferred !== null && choice.deferred !== origin.turnSequence) ||
    choice.commandId !== origin.commandId ||
    choice.messageId !== origin.messageId
  )
    return null;
  const grant = previous.grants.find((g) => g.destination.id === choice.destinationId);
  if (!grant || origin.text !== choiceText(grant)) return null;
  const selected: WorkspaceDestinationSelection | null = yield* resolveWorkspaceChoice(
    resolver,
    grant,
  );
  if (!selected || (ready && !(yield* ready(grant)))) {
    yield* access.choices.defer(ref, origin, grant);
    return null;
  }
  const { sessionEpoch, turnId } = start;
  const task = yield* access.answer({
    ...previous,
    origin,
    sessionEpoch,
    turnId,
    challengeId: previous.challengeId,
    choice: { ...grant, destination: selected.destination },
  });
  if (!task.handle) return null;
  return {
    kind: "admitted",
    task,
    handle: task.handle,
    selected: [selected],
    sessionEpoch,
    turnId,
  } satisfies WorkspaceFileAdmission;
});

export const admitWorkspaceChoice = Effect.fn("admitWorkspaceChoice")(function* (
  access: Access,
  resolver: Resolver,
  request: WorkspaceStart,
  previous: Task | undefined,
  pin: (local: boolean) => Effect.Effect<(id: string) => WorkspaceReaderConnection | undefined>,
  origins: ReturnType<typeof workspaceUserSegments>,
) {
  const { start } = request;
  const delivery =
    start.commandId?.startsWith(choicePrefix) ||
    start.payload.messageId.startsWith(choicePrefix) ||
    origins.some(
      (o) => o.commandId.startsWith(choicePrefix) || o.messageId.startsWith(choicePrefix),
    );
  if (!delivery) return { delivery: false, answer: null };
  const answer = yield* consumeWorkspaceChoice(access, resolver, request, previous, (grant) =>
    Effect.map(pin(grant.destination.owner.executionTargetId === "local"), (current) => {
      const connection = current(grant.destination.owner.executionTargetId)?.connection;
      return (
        !!connection?.supportsCapability("workspace.scoped-read") &&
        (grant.destination.scope !== "subtree" ||
          connection.supportsCapability("workspace.scoped-list"))
      );
    }),
  );
  return { delivery, answer };
});

export const WorkspaceChoiceLive = Layer.effect(
  WorkspaceAccessAnswerAdmission,
  Effect.gen(function* () {
    const access = yield* WorkspaceTaskAccess;
    const resolver = yield* WorkspaceDestinationResolver;
    const engine = yield* OrchestrationEngineService;
    return {
      answerContext: (input: Answer) =>
        Effect.succeed(workspaceChoiceContext(access, resolver, engine, input)),
    };
  }),
);
