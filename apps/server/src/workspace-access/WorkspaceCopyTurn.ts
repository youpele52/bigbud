import { receiptCapacity } from "./WorkspaceOwner.receipt.ts";
import {
  copyRenewalProof,
  copyTransferId,
  renewedCopyFile,
  suspendOfflineCopy,
} from "./WorkspaceCopyRenew.ts";
import { isDeepStrictEqual } from "node:util";
import { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import { createCodexDestinationAdmission } from "../codex/codexAppServerManager.destination.ts";
import type { CodexDestinationDispatcher } from "../orchestration-tools/codexThreadDynamicTools.destination.ts";
import {
  runWorkspaceCopy,
  workspaceCopyGrants,
  workspaceMoveUnavailable,
} from "../transfer/WorkspaceTransfer.copy.ts";
import { makeWorkspaceCopyJournal } from "../transfer/WorkspaceTransfer.journal.ts";
import {
  reconcileWorkspaceCopy,
  verifiedCopyPair,
} from "../transfer/WorkspaceTransfer.copyReplay.ts";
import { bindCheckpointOwners, matchesStream } from "../transfer/WorkspaceTransfer.copyStream.ts";
import type {
  WorkspaceCopyInput,
  WorkspaceCopyOwners,
} from "../transfer/WorkspaceTransfer.copyOwners.ts";
import type { WorkspaceDestinationResolver } from "./WorkspaceDestinationResolver.ts";
import { resolveLiteral, type WorkspaceStart } from "./WorkspaceRequest.ts";
import { supportsWorkspaceCopy } from "./WorkspaceOwner.copy.ts";
import type { Binding, Grant, PendingTurn, Task } from "./WorkspaceTaskAccess.types.ts";
import { interpretWorkspaceRequest } from "./WorkspaceTaskIntent.ts";
import { workspaceUserSegments } from "./WorkspaceTaskIntent.provenance.ts";
import type { PreparedWorkspaceTurn } from "./WorkspaceTurnCoordinator.ts";

interface Services extends WorkspaceCopyOwners {
  readonly resolver: typeof WorkspaceDestinationResolver.Service;
  readonly issue?: typeof createCodexDestinationAdmission | undefined;
  readonly sql: SqlClient.SqlClient;
}
const refused: PreparedWorkspaceTurn = {
  turn: null,
  notice:
    "No copy was made. Ask for one exact readable source and one new, absent destination on supported connected hosts. Do not retry by reading the content into chat or writing it yourself.",
};

const uncertain: PreparedWorkspaceTurn = {
  turn: null,
  notice:
    "Copy publication is unconfirmed. No copy was retried. Inspect the destination before any new request. Do not retry through another route.",
};

// Fresh discovery issues new IDs and a successful create changes the absent leaf.
// Compare the physical pair and revalidate the observed entries without renewing any
// transfer privilege. Missing or changed evidence can only yield an unknown outcome.
function matchesFrozen(grant: Grant, observed: Grant["destination"], output: boolean) {
  const frozen = grant.destination;
  // Only for reporting an existing dispatch: a restarted owner can have a new
  // incarnation. Never carry this substitution into grants or a write lease.
  if (observed.revision !== observed.owner.bindingRevision) return false;
  return isDeepStrictEqual(observed, {
    ...frozen,
    id: observed.id,
    revision: observed.revision,
    owner: { ...frozen.owner, bindingRevision: observed.owner.bindingRevision },
    ...(output ? { leafIdentity: observed.leafIdentity } : {}),
  });
}

// A server-issued pair is the only argument a model can select. It cannot change
// either endpoint, or turn the copy into a general-purpose read, write or move.
export const prepareWorkspaceCopy = Effect.fn("prepareWorkspaceCopy")(
  function* (services: Services, request: WorkspaceStart, previousTask?: Task) {
    const origins = workspaceUserSegments(request.start, request.history);
    const command = origins[0];
    if (!command || origins.length !== 1) return null;
    let originalTurnId = request.turnId;
    let origin = command;
    if (previousTask) {
      if (
        previousTask.assignmentId ||
        previousTask.backendId !== request.backendId ||
        previousTask.threadId !== command.threadId ||
        !previousTask.grants.some((g) => g.operation.startsWith("copy:read:")) ||
        interpretWorkspaceRequest(command).kind !== "continue"
      )
        return null;
      const [original] = yield* services.sql<{
        turn_id: string;
      }>`SELECT turn_id FROM workspace_task_turns WHERE task_id=${previousTask.taskId} AND backend_id=${request.backendId} AND thread_id=${command.threadId} AND command_id IS NOT NULL ORDER BY revision LIMIT 1`;
      const start = request.history.find((event) => event.eventId === original?.turn_id);
      if (
        !start ||
        start.type !== "thread.turn-start-requested" ||
        start.sequence >= command.turnSequence
      )
        return uncertain;
      const segments = workspaceUserSegments(start, request.history);
      if (segments.length !== 1 || !segments[0]) return uncertain;
      origin = segments[0];
      originalTurnId = start.eventId;
    }
    const intent = interpretWorkspaceRequest(origin);
    if (
      intent.kind !== "new" ||
      !intent.clauses.some((c) => c.action === "copy" || c.action === "move")
    )
      return null;
    if (intent.clauses.some((clause) => clause.action === "move")) {
      return {
        refusal: workspaceMoveUnavailable,
        turn: null,
        notice:
          "Move is unavailable. The source owner cannot atomically delete only the exact file and version that was copied. Nothing was copied or deleted. If you want to keep the original, explicitly request a copy to a new, absent destination instead. Do not copy or delete through another route.",
      } satisfies PreparedWorkspaceTurn & { readonly refusal: typeof workspaceMoveUnavailable };
    }
    const clause = intent.clauses[0];
    if (
      !clause ||
      intent.clauses.length !== 1 ||
      clause.action !== "copy" ||
      clause.workers ||
      clause.targets.length !== 2
    )
      return refused;
    const { access, resolver, current } = services;
    const { backendId, turnId, sessionEpoch } = request;
    const { threadId } = origin;
    const transferId = copyTransferId(backendId, origin, originalTurnId);
    // The verified user segment, not a provider invocation or newly resolved file,
    // identifies an existing copy. Look it up before admitting any new work.
    const [existing] = yield* services.sql<{ task_id: string; turn_id: string }>`
      SELECT task_id,turn_id FROM workspace_task_turns
      WHERE backend_id=${backendId} AND thread_id=${threadId} AND command_id=${origin.commandId}
        AND message_id=${origin.messageId} AND segment_id=${String(origin.sourceSequence)}`;
    if (previousTask && existing?.task_id !== previousTask.taskId) return uncertain;
    if (existing) {
      if (existing.turn_id !== originalTurnId) return uncertain;
      const task = yield* access.inspect({ backendId, threadId, taskId: existing.task_id });
      if (previousTask && task.revision !== previousTask.revision) return uncertain;
      const read = task.grants.find((g) => g.operation.startsWith("copy:read:"));
      const create = task.grants.find((g) => g.operation.startsWith("copy:create:"));
      if (task.assignmentId || task.grants.length !== 2 || !read || !create) return uncertain;
      const grants = yield* Effect.try(() =>
        verifiedCopyPair({ transferId, source: read, destination: create }),
      );
      if (!isDeepStrictEqual(grants, [read, create])) return uncertain;
      const suspend = (observedOffline = false) =>
        previousTask
          ? suspendOfflineCopy(
              services,
              request,
              task,
              originalTurnId,
              transferId,
              grants,
              observedOffline,
            ).pipe(
              Effect.map((paused) =>
                paused
                  ? {
                      turn: null,
                      notice:
                        "The copy is suspended while a workspace is offline. Reconnect and explicitly Continue to revalidate the same files. No publication was attempted on this turn.",
                    }
                  : uncertain,
              ),
            )
          : Effect.succeed(uncertain);
      const source = yield* resolveLiteral(resolver, clause.targets[0]!, origin);
      const destination = yield* resolveLiteral(resolver, clause.targets[1]!, origin);
      if (!source || !destination) return yield* suspend();
      if (
        !matchesFrozen(read, source.destination, false) ||
        !matchesFrozen(create, destination.destination, true)
      )
        return uncertain;
      for (const entry of [source, destination]) {
        const check = yield* resolver.revalidate(entry.request, entry.destination);
        if (check.status === "offline") return yield* suspend(true);
        if (check.status !== "resolved" || !isDeepStrictEqual(check.destination, entry.destination))
          return uncertain;
      }
      const result = yield* Effect.tryPromise(() =>
        makeWorkspaceCopyJournal(services.sql, task).exclusive(transferId, async (checkpoint) => {
          if (checkpoint?.phase !== "streaming")
            return reconcileWorkspaceCopy(services, task, transferId, grants, checkpoint);
          // Never renew on startup/replay. A new trusted Continue selects the original
          // pair, with fresh owner incarnations but identical leaf/root identities.
          if (!previousTask || !matchesStream(task, transferId, grants, checkpoint))
            return { status: "interrupted" as const };
          const proof = copyRenewalProof(request, task, originalTurnId, checkpoint);
          const from = renewedCopyFile(read.destination, source.destination);
          const to = renewedCopyFile(create.destination, destination.destination);
          const sourceOwner = current(read.destination.owner.executionTargetId);
          const targetOwner = current(create.destination.owner.executionTargetId);
          if (
            !proof ||
            !from ||
            !to ||
            !sourceOwner ||
            !targetOwner ||
            !sourceOwner.agentEpoch ||
            !targetOwner.agentEpoch ||
            !isDeepStrictEqual(sourceOwner.owner, from.owner) ||
            !isDeepStrictEqual(targetOwner.owner, to.owner) ||
            !supportsWorkspaceCopy(sourceOwner.connection, "read") ||
            !supportsWorkspaceCopy(targetOwner.connection, "create")
          )
            return { status: "interrupted" as const };
          const renewed = {
            transferId,
            source: { ...source, destination: from },
            destination: { ...destination, destination: to },
            resumeFrom: bindCheckpointOwners(checkpoint, grants),
          };
          const resumed = await Effect.runPromise(
            access.admit({
              kind: "continue",
              backendId,
              threadId,
              taskId: task.taskId,
              revision: task.revision,
              grants: workspaceCopyGrants(renewed),
              sessionEpoch,
              turnId,
              origin: command,
              copyRenewal: proof,
            }),
          );
          return { status: "resume" as const, task: resumed, pair: renewed };
        }),
      );
      if (result.status === "resume")
        return dispatchTurn(services, request, result.pair, result.task);
      if (result.status === "interrupted") {
        if (grants.some((g) => !current(g.destination.owner.executionTargetId)))
          return yield* suspend();
        return {
          turn: null,
          notice:
            "The previous copy was interrupted. Only an explicit Continue can revalidate the original pair. No publication was attempted on this turn.",
        };
      }
      if (result.status === "copied")
        return {
          turn: null,
          notice: `The destination owner confirmed the original copy (${result.size} bytes). No new copy was made. Do not repeat the operation.`,
        } satisfies PreparedWorkspaceTurn;
      return result.status === "denied" ? refused : uncertain;
    }
    const source = yield* resolveLiteral(resolver, clause.targets[0]!, origin);
    const destination = yield* resolveLiteral(resolver, clause.targets[1]!, origin);
    if (
      !source ||
      !destination ||
      [source, destination].some(
        (s) => s.destination.scope !== "file" || s.destination.owner.backendId !== backendId,
      )
    )
      return refused;
    if ((yield* access.findOpen({ backendId, threadId }))?.task.assignmentId) return refused;
    const pair = { source, destination, transferId };
    if (destination.destination.leafIdentity !== null) return refused;
    const grants = yield* Effect.try(() => workspaceCopyGrants(pair));
    if (
      !current(source.destination.owner.executionTargetId)?.connection.supportsCapability(
        "workspace.scoped-read",
      ) ||
      !current(destination.destination.owner.executionTargetId)?.connection.supportsCapability(
        "workspace.scoped-create",
      )
    )
      return refused;
    const task = yield* access.admit({
      kind: "new",
      backendId,
      threadId,
      sessionEpoch,
      turnId,
      origin,
      grants,
    });
    return dispatchTurn(services, request, pair, task);
  },
  Effect.catch(() => Effect.succeed(uncertain)),
);

function dispatchTurn(
  services: Services,
  request: WorkspaceStart,
  pair: WorkspaceCopyInput,
  task: PendingTurn,
): PreparedWorkspaceTurn {
  const { backendId, turnId, sessionEpoch } = request;
  const { threadId } = task;
  const { transferId } = pair;
  const { access } = services;
  const { handle, taskId, revision } = task;
  if (!handle) return refused;
  const admission = (services.issue ?? createCodexDestinationAdmission)({
    backendId,
    threadId: ThreadId.make(threadId),
    orchestrationTurnId: turnId,
    sessionEpoch: Number(sessionEpoch),
    grantRevision: revision,
  });
  let acknowledged: Promise<Binding> | undefined;
  const dispatch: CodexDestinationDispatcher = async (token, call) => {
    const { native, signal } = admission;
    if (
      token !== admission ||
      !native ||
      signal.aborted ||
      call.tool !== "destination_copy" ||
      Object.keys(call.arguments).length !== 1 ||
      !Object.hasOwn(call.arguments, "transferId") ||
      call.arguments.transferId !== transferId
    )
      throw new Error("This call is not the authorized copy.");
    const binding = {
      backendId,
      threadId,
      taskId,
      revision,
      sessionEpoch,
      turnId,
      handle,
      ...native,
    };
    acknowledged ??= Effect.runPromise(access.bind(binding)).then(() => binding);
    try {
      const result = await runWorkspaceCopy(pair, await acknowledged, services, signal);
      return {
        success: result.status === "copied",
        contentItems: [
          {
            type: "inputText",
            text: JSON.stringify(result.status === "receiptCapacity" ? receiptCapacity : result),
          },
        ],
      };
    } catch {
      return {
        success: false,
        contentItems: [
          {
            type: "inputText",
            text: "Copy not confirmed. Inspect the destination before retrying. Do not use another route.",
          },
        ],
      };
    }
  };
  return {
    turn: { admission, dispatch },
    notice: `Use destination_copy with transferId ${transferId} for the exact requested pair. No other destination operations are authorized. Do not retry an uncertain publication.`,
  } satisfies PreparedWorkspaceTurn;
}
