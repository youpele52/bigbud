/**
 * Tool update gate. While Maintenance updates one tool, new turns of the providers that run on it
 * stay queued; every other provider keeps working. Holds are durable with their operation and are
 * restored before the engine flushes any queue, so a restart never starts a turn on a half-updated
 * tool. Only local backends compose it; consumers read it with `Effect.serviceOption`.
 *
 * It also remembers sessions Maintenance stopped for an update, so their next turn resumes the
 * same native session instead of replaying the transcript into a new one.
 */
import type { ProviderKind, ThreadId } from "@bigbud/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

/** While an operation is in one of these states the installed tool is still untouched. */
const UNLOCKED_STATES = new Set(["refreshing", "previewing", "needs_approval", "waiting_for_tool"]);

export interface StoppedToolSession {
  readonly threadId: ThreadId;
  readonly provider: ProviderKind;
  readonly resumeCursor: unknown;
}

export interface ToolUpdateGateShape {
  /** New turns of this provider wait in their queues; running work may still finish. */
  readonly isHeld: (provider: ProviderKind) => boolean;
  /** The tool's files are being replaced: nothing may start on this provider at all. */
  readonly isLocked: (provider: ProviderKind) => boolean;
  readonly hold: (operationId: string, providers: ReadonlyArray<ProviderKind>) => void;
  readonly lock: (operationId: string, locked: boolean) => void;
  /** Ends one operation's hold and wakes the queues when it actually held something. */
  readonly release: (operationId: string) => Effect.Effect<void>;
  readonly onRelease: (hook: Effect.Effect<void>) => void;
  /** Loads the durable holds and stopped sessions; called before the engine flushes any queue. */
  readonly restore: (sql: SqlClient.SqlClient) => Effect.Effect<void, SqlError>;
  readonly rememberStopped: (session: StoppedToolSession) => void;
  readonly stoppedSession: (threadId: ThreadId) => StoppedToolSession | undefined;
  /** Drops the remembered session once a turn has used, or replaced, it. */
  readonly forgetStopped: (threadId: ThreadId) => Effect.Effect<void>;
}

export class ToolUpdateGate extends Context.Service<ToolUpdateGate, ToolUpdateGateShape>()(
  "bigbud/command-admission/ToolUpdateGate",
) {}

export function makeToolUpdateGate(): ToolUpdateGateShape {
  const holds = new Map<string, ReadonlySet<ProviderKind>>();
  const locks = new Set<string>();
  const stopped = new Map<ThreadId, StoppedToolSession>();
  const hooks: Array<Effect.Effect<void>> = [];
  let store: SqlClient.SqlClient | undefined;
  return {
    isHeld: (provider) => [...holds.values()].some((providers) => providers.has(provider)),
    isLocked: (provider) => [...locks].some((id) => holds.get(id)?.has(provider)),
    lock: (operationId, locked) => {
      if (locked) locks.add(operationId);
      else locks.delete(operationId);
    },
    hold: (operationId, providers) => {
      if (providers.length > 0) holds.set(operationId, new Set(providers));
    },
    release: (operationId) =>
      Effect.suspend(() => {
        locks.delete(operationId);
        if (!holds.delete(operationId)) return Effect.void;
        return Effect.forEach(hooks, (hook) => hook.pipe(Effect.ignoreCause({ log: true })), {
          discard: true,
        });
      }),
    onRelease: (hook) => {
      hooks.push(hook);
    },
    restore: Effect.fn("ToolUpdateGate.restore")(function* (sql) {
      store = sql;
      const held = yield* sql<{ id: string; held: string; state: string }>`
        SELECT id, held, state FROM maintenance_operations WHERE held IS NOT NULL`;
      for (const row of held) {
        holds.set(row.id, new Set(JSON.parse(row.held) as ProviderKind[]));
        if (!UNLOCKED_STATES.has(row.state)) locks.add(row.id);
      }
      const sessions = yield* sql<{ threadId: ThreadId; provider: ProviderKind; cursor: string }>`
        SELECT thread_id AS "threadId", provider, resume_cursor AS cursor
        FROM maintenance_stopped_sessions`;
      for (const row of sessions)
        stopped.set(row.threadId, {
          threadId: row.threadId,
          provider: row.provider,
          resumeCursor: JSON.parse(row.cursor),
        });
    }),
    rememberStopped: (session) => {
      stopped.set(session.threadId, session);
    },
    stoppedSession: (threadId) => stopped.get(threadId),
    forgetStopped: (threadId) =>
      Effect.suspend(() => {
        if (!stopped.delete(threadId) || !store) return Effect.void;
        return store`DELETE FROM maintenance_stopped_sessions WHERE thread_id=${threadId}`.pipe(
          Effect.ignoreCause({ log: true }),
        );
      }),
  };
}
