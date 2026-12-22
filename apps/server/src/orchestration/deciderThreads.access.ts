/**
 * Decider rules for child access following (child-access-follows-parent plan).
 *
 * `accessSource` is derived from the command, never from client input:
 * - a server sync command (`server:access-sync:`) stamps `parent`;
 * - the one-time reconcile marks a child changed by hand with `server:access-reconcile:user:`;
 * - a user-issued explicit Access change on a child that actually changes its access stamps
 *   `user`, which stops the child following its parent.
 * Modes carried by turn starts, queue releases, confirmations and agent observations never stamp.
 *
 * @module deciderThreads.access
 */
import type {
  OrchestrationCommand,
  OrchestrationEvent,
  OrchestrationReadModel,
  OrchestrationThread,
} from "@bigbud/contracts";
import {
  THREAD_ACCESS_SYNC_COMMAND_PREFIX,
  type ThreadAccessSource,
} from "@bigbud/contracts/orchestration/orchestration.access.ts";
import { isLiveThread } from "@bigbud/shared/threadAccess";
import { Effect } from "effect";

import { isUntrustedCommandId } from "../orchestration-tools/ThreadCoordinationConfirmation.trust.ts";
import { requireThreadNotDeleting } from "./commandInvariants.ts";
import { nowIso, withEventBase } from "./deciderHelpers.ts";
import { OrchestrationCommandInvariantError } from "./Errors.ts";
import { seedAccessGroups } from "./threadAccess.groups.ts";
import { accessRequestChanges } from "./threadAccess.logic.ts";

/** Command ID prefix of the reconcile marking a child whose access was changed by hand. */
export const THREAD_ACCESS_RECONCILE_USER_COMMAND_PREFIX = "server:access-reconcile:user:";

type Event = Omit<OrchestrationEvent, "sequence">;
type AccessCommand = Extract<
  OrchestrationCommand,
  { type: "thread.runtime-mode.set" | "thread.provider-modes.set" }
>;

function userChangedAccess(command: AccessCommand, thread: OrchestrationThread): boolean {
  // The decider is pure: group ids and access tags come from the provider's seed groups,
  // which share ids with its live groups.
  const groups = seedAccessGroups(thread.session?.providerName ?? thread.modelSelection.provider);
  return accessRequestChanges(groups, thread, {
    runtimeMode: command.runtimeMode,
    ...(command.type === "thread.provider-modes.set"
      ? { selection: command.pendingSelection ?? command.selection }
      : {}),
  });
}

export function accessSourceForCommand(
  command: OrchestrationCommand,
  thread: OrchestrationThread | undefined,
): ThreadAccessSource | undefined {
  if (command.type !== "thread.runtime-mode.set" && command.type !== "thread.provider-modes.set") {
    return undefined;
  }
  if (command.commandId.startsWith(THREAD_ACCESS_SYNC_COMMAND_PREFIX)) return "parent";
  if (command.commandId.startsWith(THREAD_ACCESS_RECONCILE_USER_COMMAND_PREFIX)) return "user";
  if (!thread?.parentThread || isUntrustedCommandId(command.commandId)) return undefined;
  return userChangedAccess(command, thread) ? "user" : undefined;
}

/** Stamps `accessSource` on the access event a mode command produced. */
export function withAccessSource(
  command: OrchestrationCommand,
  readModel: OrchestrationReadModel,
  result: Event | ReadonlyArray<Event>,
): Event | ReadonlyArray<Event> {
  if (command.type !== "thread.runtime-mode.set" && command.type !== "thread.provider-modes.set") {
    return result;
  }
  const accessSource = accessSourceForCommand(
    command,
    readModel.threads.find((thread) => thread.id === command.threadId),
  );
  if (accessSource === undefined) return result;
  const stamp = (event: Event): Event =>
    event.type === "thread.runtime-mode-set" || event.type === "thread.provider-modes-set"
      ? ({ ...event, payload: { ...event.payload, accessSource } } as Event)
      : event;
  return Array.isArray(result) ? result.map(stamp) : stamp(result as Event);
}

/**
 * `thread.access.follow-parent`: re-links a child to its parent's access. The event keeps the
 * child's current level and only flips the follow flag; the sync reactor then applies the
 * parent's access through the same validated command path a manual change uses, so no gate
 * or running turn is bypassed.
 */
export const decideThreadAccessFollowParent = Effect.fn("decideThreadAccessFollowParent")(
  function* ({
    command,
    readModel,
  }: {
    readonly command: Extract<OrchestrationCommand, { type: "thread.access.follow-parent" }>;
    readonly readModel: OrchestrationReadModel;
  }): Effect.fn.Return<Event, OrchestrationCommandInvariantError> {
    const thread = yield* requireThreadNotDeleting({
      readModel,
      command,
      threadId: command.threadId,
    });
    const parentId = thread.parentThread?.threadId;
    if (!isLiveThread(readModel.threads.find((candidate) => candidate.id === parentId))) {
      return yield* new OrchestrationCommandInvariantError({
        commandType: command.type,
        detail: `Thread '${command.threadId}' has no parent thread to follow.`,
      });
    }
    const occurredAt = nowIso();
    return {
      ...withEventBase({
        aggregateKind: "thread",
        aggregateId: command.threadId,
        occurredAt,
        commandId: command.commandId,
      }),
      type: "thread.runtime-mode-set",
      payload: {
        threadId: command.threadId,
        runtimeMode: thread.runtimeMode,
        accessSource: "parent",
        updatedAt: occurredAt,
      },
    };
  },
);
