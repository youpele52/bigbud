import type { OrchestrationThread, ProviderKind, ProviderSession } from "@bigbud/contracts";
import { CommandId } from "@bigbud/contracts/core/baseSchemas";
import * as Effect from "effect/Effect";
import { hasActiveQueueReservation } from "../../orchestration/QueuedPromptPolicy.logic.ts";
import {
  hasActiveThreadTurnOrSession,
  isThreadWaitingForUser,
} from "../../orchestration/ThreadDispatchSafety.logic.ts";
import { isLiveProviderSessionIdle } from "../../provider/liveProviderSessionIdle.ts";
import type { Owner } from "../owner.ts";
import { updatableTools } from "../tools.ts";
import { usage } from "../worker.ts";
import type { Operation } from "./Operation.store.ts";

const run = Effect.runPromise;
const MAX_NAMES = 8;

export interface ToolUse {
  /** What must finish first, in words the user can act on. Empty means the tool is free. */
  readonly waiting: ReadonlyArray<string>;
  /** Some of it runs outside bigbud, so holding chats here does not help it end. */
  readonly outside: boolean;
  /** Idle sessions that would keep the old files open; each can resume where it left off. */
  readonly stoppable: ReadonlyArray<ProviderSession>;
  /** False when some process using the tool could not be read. */
  readonly confirmed: boolean;
}

const chatName = (thread: OrchestrationThread | undefined) =>
  thread ? `Chat “${thread.title}”` : "A bigbud chat";

/** Work the thread itself still owes: a turn, a start, an approval, a subagent or a background task. */
export function threadBusy(thread: OrchestrationThread) {
  return (
    hasActiveThreadTurnOrSession(thread) ||
    thread.pendingTurnStart != null ||
    hasActiveQueueReservation(thread) ||
    isThreadWaitingForUser(thread) ||
    (thread.session !== null &&
      thread.session.status !== "stopped" &&
      (thread.tasks ?? []).some(
        (task) =>
          (task.kind === "providerSubagent" || task.membership?.background === true) &&
          (task.status === "pending" || task.status === "inProgress"),
      ))
  );
}

const threadProvider = (thread: OrchestrationThread): ProviderKind =>
  (thread.session && thread.session.status !== "stopped"
    ? (thread.session.providerName as ProviderKind | null)
    : null) ?? (thread.modelSelection.provider as ProviderKind);

/** Finds everything that uses one tool. Work on any other tool never delays its update. */
export async function toolUse(owner: Owner, operation: Operation): Promise<ToolUse> {
  const { proof } = operation.plan;
  const affected = new Set(updatableTools.get(operation.tool)?.providers);
  const replacedInUse = proof.update_style !== "side_by_side";
  // The tool's own service is restarted after the update, so its sessions are not replaced.
  const restartsService = updatableTools.get(operation.tool)?.service !== undefined;
  const threads = (await run(owner.orchestrationEngine.getReadModel())).threads;
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const sessions = (await run(owner.providerService.listSessions())).filter((session) =>
    affected.has(session.provider),
  );
  const waiting = new Set<string>();
  const stoppable: ProviderSession[] = [];

  for (const thread of threads)
    if (thread.deletedAt === null && affected.has(threadProvider(thread)) && threadBusy(thread))
      waiting.add(chatName(thread));
  for (const session of sessions) {
    const thread = byId.get(session.threadId);
    if (!isLiveProviderSessionIdle(session)) waiting.add(chatName(thread));
    if (waiting.has(chatName(thread)) || !replacedInUse || restartsService) continue;
    const { sessionRecovery } = await run(owner.providerService.getCapabilities(session.provider));
    if (
      session.resumeCursor != null &&
      sessionRecovery !== "fresh-restart" &&
      sessionRecovery !== "unsupported"
    )
      stoppable.push(session);
    else waiting.add(`${chatName(thread)} (close it to continue)`);
  }

  if (!replacedInUse)
    return { waiting: [...waiting], outside: false, stoppable: [], confirmed: true };
  const found = await usage(owner.request, proof);
  for (const process of found.processes) {
    if (process.class === "other") waiting.add(`${process.name} outside bigbud`);
    // A session bigbud is about to stop explains its own process; anything else must finish.
    if (process.class === "bigbud" && !restartsService && sessions.length === 0)
      waiting.add(`bigbud, which is still using ${operation.plan.name}`);
  }
  return {
    waiting: [...waiting].slice(0, MAX_NAMES),
    outside: found.processes.some((process) => process.class === "other"),
    stoppable,
    confirmed: found.confirmed,
  };
}

/**
 * Stops idle sessions so no process keeps the old files open. The resume cursor is saved first,
 * so the next message continues the same native session, even after a restart.
 */
export async function stopIdleSessions(
  owner: Owner,
  operation: Operation,
  sessions: ReadonlyArray<ProviderSession>,
) {
  const { sql, toolUpdates, providerService, orchestrationEngine } = owner;
  for (const session of sessions) {
    const { threadId, provider, resumeCursor } = session;
    const now = new Date().toISOString();
    await run(sql`INSERT INTO maintenance_stopped_sessions
      (thread_id,provider,resume_cursor,operation_id,stopped_at)
      VALUES(${threadId},${provider},${JSON.stringify(resumeCursor)},${operation.id},${Date.now()})
      ON CONFLICT(thread_id) DO UPDATE SET provider=excluded.provider,
        resume_cursor=excluded.resume_cursor,operation_id=excluded.operation_id,
        stopped_at=excluded.stopped_at`);
    toolUpdates.rememberStopped({ threadId, provider, resumeCursor });
    await run(providerService.stopSession({ threadId }));
    const thread = (await run(orchestrationEngine.getReadModel())).threads.find(
      (candidate) => candidate.id === threadId,
    );
    if (!thread?.session || thread.session.status === "stopped") continue;
    await run(
      orchestrationEngine.dispatch({
        type: "thread.session.set",
        commandId: CommandId.make(`server:maintenance:session-stop:${operation.id}:${threadId}`),
        threadId,
        session: { ...thread.session, status: "stopped", activeTurnId: null, updatedAt: now },
        expectedSessionEpoch: thread.session.sessionEpoch ?? 0,
        createdAt: now,
      }),
    );
  }
}
