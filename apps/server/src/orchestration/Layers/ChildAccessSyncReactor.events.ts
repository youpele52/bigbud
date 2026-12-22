/**
 * Event handling of the child access sync reactor (child-access-follows-parent plan).
 *
 * - A confirmed access change on any thread syncs its live, following children; each child's
 *   own sync event then cascades to its children. A depth limit and a visited set per root
 *   event stop a corrupt parent cycle from looping.
 * - **Follow parent** (an access event stamped `parent` that is not a sync) syncs that child.
 * - A busy child is deferred and retried once it is idle, never interrupted.
 * - A confirmed mode event that left the parent's access alone (a Plan toggle) syncs nothing.
 * - Until the one-time reconcile finishes, propagation skips children it has not classified
 *   yet (`ChildAccessSyncReactor.gate.ts`).
 *
 * Sync command IDs are deterministic (`server:access-sync:<eventId>:<childId>`), so handling
 * the same event twice dispatches nothing new.
 *
 * @module ChildAccessSyncReactor.events
 */
import type { OrchestrationEvent, OrchestrationThread, ThreadId } from "@bigbud/contracts";
import { THREAD_ACCESS_SYNC_COMMAND_PREFIX } from "@bigbud/contracts/orchestration/orchestration.access.ts";
import { ThreadId as ThreadIdSchema } from "@bigbud/contracts";
import { isLiveThread } from "@bigbud/shared/threadAccess";
import { Effect } from "effect";
import type * as SqlClient from "effect/sql/SqlClient";

import { getOrchestrationThread } from "../Services/OrchestrationEngine.ts";
import { makeReconcileGate } from "./ChildAccessSyncReactor.gate.ts";
import { seedAccessGroups } from "../threadAccess.groups.ts";
import { threadAccessKey, threadAccessState } from "../threadAccess.logic.ts";
import {
  accessSyncCommandId,
  isAccessChangeBusy,
  syncChildAccess,
  type ChildAccessSyncDeps,
  type ChildAccessSyncResult,
} from "./ChildAccessSyncReactor.sync.ts";

export const CHILD_ACCESS_SYNC_MAX_DEPTH = 32;
const MAX_TRACKED = 1024;

interface Chain {
  readonly depth: number;
  readonly visited: ReadonlySet<string>;
}

export interface ChildAccessSyncEventDeps extends ChildAccessSyncDeps {
  readonly sql: SqlClient.SqlClient;
}

/** Live children that follow their parent's access, straight from the indexed projection. */
export const listFollowingChildIds = (sql: SqlClient.SqlClient, parentId: string) =>
  sql<{ readonly threadId: string }>`
    SELECT thread_id AS "threadId" FROM projection_threads
    WHERE parent_thread_id = ${parentId}
      AND access_follows_parent = 1
      AND deleted_at IS NULL
      AND deleting_at IS NULL
    ORDER BY thread_id
  `.pipe(Effect.map((rows) => rows.map((row) => ThreadIdSchema.make(row.threadId))));

type AccessEvent = Extract<
  OrchestrationEvent,
  { type: "thread.runtime-mode-set" | "thread.provider-modes-set" }
>;

/** A confirmed access change: never an unconfirmed (pending) provider-mode request. */
export const isConfirmedAccessEvent = (event: OrchestrationEvent): event is AccessEvent =>
  event.type === "thread.runtime-mode-set" ||
  (event.type === "thread.provider-modes-set" && !event.payload.pendingSelection);

/** Bounded insert: only a new key evicts the oldest entry once the map is full. */
const remember = <V>(map: Map<string, V>, key: string, value: V) => {
  if (!map.has(key) && map.size >= MAX_TRACKED) map.delete(map.keys().next().value!);
  map.set(key, value);
};

const extend = (chain: Chain, threadId: string): Chain => ({
  depth: chain.depth + 1,
  visited: new Set([...chain.visited, threadId]),
});

export function makeChildAccessSyncHandler(deps: ChildAccessSyncEventDeps) {
  /** Dispatched sync command ID → the chain its event continues. */
  const chains = new Map<string, Chain>();
  /** Busy child → the chain to continue once it is idle. */
  const deferred = new Map<string, Chain>();
  /** Thread → the access its children were last synced to (`threadAccessKey`). */
  const lastAccess = new Map<string, string>();
  const reconcileGate = makeReconcileGate();

  /** Records the parent's access; false when it equals the access its children last got. */
  const accessChanged = (parent: OrchestrationThread) => {
    const state = threadAccessState(parent);
    const key = threadAccessKey(seedAccessGroups(state.provider), state);
    if (lastAccess.get(parent.id) === key) return false;
    remember(lastAccess, parent.id, key);
    return true;
  };

  /** `chain` is the parent's: a deferred child resumes from it, a dispatch extends it. */
  const syncOne = Effect.fn("ChildAccessSync.syncOne")(function* (input: {
    readonly parent: OrchestrationThread;
    readonly child: OrchestrationThread;
    readonly triggerId: string;
    readonly createdAt: string;
    readonly chain: Chain;
  }): Effect.fn.Return<ChildAccessSyncResult> {
    const result = yield* syncChildAccess(deps, input);
    if (result === "deferred") remember(deferred, input.child.id, input.chain);
    else deferred.delete(input.child.id);
    if (result === "dispatched") {
      remember(
        chains,
        accessSyncCommandId(input.triggerId, input.child.id),
        extend(input.chain, input.parent.id),
      );
    }
    return result;
  });

  /** Syncs a child to its current parent (Follow parent, deferred retry, reconcile). */
  const syncFromParent = Effect.fn("ChildAccessSync.syncFromParent")(function* (
    child: OrchestrationThread,
    triggerId: string,
    createdAt: string,
    chain: Chain,
  ) {
    const parentId = child.parentThread?.threadId;
    if (parentId === undefined || chain.visited.has(parentId)) return "skipped" as const;
    if (chain.depth >= CHILD_ACCESS_SYNC_MAX_DEPTH) return "skipped" as const;
    const parent = yield* getOrchestrationThread(deps.engine, parentId);
    if (!isLiveThread(parent)) return "skipped" as const;
    return yield* syncOne({ parent, child, triggerId, createdAt, chain });
  });

  const propagate = Effect.fn("ChildAccessSync.propagate")(function* (
    event: AccessEvent,
    chain: Chain,
  ) {
    const parentId = event.payload.threadId;
    if (chain.depth >= CHILD_ACCESS_SYNC_MAX_DEPTH) {
      yield* Effect.logWarning("child access sync stopped at the depth limit", { parentId });
      return;
    }
    const parent = yield* getOrchestrationThread(deps.engine, parentId);
    if (!isLiveThread(parent) || !accessChanged(parent)) return;
    const visited = extend(chain, parentId).visited;
    for (const childId of yield* listFollowingChildIds(deps.sql, parentId)) {
      if (visited.has(childId) || !reconcileGate.allows(childId)) continue;
      const child = yield* getOrchestrationThread(deps.engine, childId);
      if (!child) continue;
      yield* syncOne({
        parent,
        child,
        triggerId: event.eventId,
        createdAt: event.occurredAt,
        chain,
      });
    }
  });

  const retryDeferred = Effect.fn("ChildAccessSync.retryDeferred")(function* (
    event: OrchestrationEvent,
  ) {
    if (event.aggregateKind !== "thread") return;
    const chain = deferred.get(event.aggregateId);
    if (!chain) return;
    const child = yield* getOrchestrationThread(deps.engine, event.aggregateId as ThreadId);
    if (!isLiveThread(child) || child.accessFollowsParent === false) {
      deferred.delete(event.aggregateId);
      return;
    }
    if (isAccessChangeBusy(child)) return;
    yield* syncFromParent(child, event.eventId, event.occurredAt, chain);
  });

  const handleEventUnlocked = Effect.fn("ChildAccessSync.handleEvent")(function* (
    event: OrchestrationEvent,
  ) {
    if (isConfirmedAccessEvent(event)) {
      const commandId = event.commandId ?? "";
      const chain = chains.get(commandId) ?? { depth: 0, visited: new Set<string>() };
      chains.delete(commandId);
      const isSync = commandId.startsWith(THREAD_ACCESS_SYNC_COMMAND_PREFIX);
      if (event.payload.accessSource === "parent" && !isSync) {
        // Follow parent: re-linked by the user, so sync it straight away.
        const child = yield* getOrchestrationThread(deps.engine, event.payload.threadId);
        if (child) yield* syncFromParent(child, event.eventId, event.occurredAt, chain);
      }
      yield* propagate(event, chain);
    }
    yield* retryDeferred(event);
  });

  return {
    handleEvent: (event: OrchestrationEvent) => reconcileGate.exclusive(handleEventUnlocked(event)),
    /** Shared with the one-time reconcile of existing children. */
    reconcileGate,
    /** Syncs one child to its parent once (the reconcile of existing children). */
    syncFromParent: (child: OrchestrationThread, triggerId: string, createdAt: string) =>
      syncFromParent(child, triggerId, createdAt, { depth: 0, visited: new Set() }),
    /** Test seam: busy children waiting to be retried. */
    deferredCount: () => deferred.size,
  };
}

export type ChildAccessSyncHandler = ReturnType<typeof makeChildAccessSyncHandler>;
