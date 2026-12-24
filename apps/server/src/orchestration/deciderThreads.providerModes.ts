import { providerModeSelectionsEqual } from "@bigbud/shared/providerModes";
/**
 * Decider case for `thread.provider-modes.set` (provider-native modes plan, Phase 2).
 *
 * Validation against the provider's published groups and derivation of the legacy
 * values already happened before dispatch (`providerModeCommand.ts`), so this stays a
 * pure copy into the event and replay never depends on later group changes.
 *
 * @module deciderThreads.providerModes
 */
import type {
  OrchestrationCommand,
  OrchestrationEvent,
  OrchestrationReadModel,
} from "@bigbud/contracts";
import { Effect } from "effect";

import { requireThreadNotDeleting } from "./commandInvariants.ts";
import { nowIso, withEventBase } from "./deciderHelpers.ts";
import { OrchestrationCommandInvariantError } from "./Errors.ts";

export type ThreadProviderModesCommand = Extract<
  OrchestrationCommand,
  { type: "thread.provider-modes.set" | "thread.provider-modes.confirm" }
>;

export const decideThreadProviderModesCommand = Effect.fn("decideThreadProviderModesCommand")(
  function* ({
    command,
    readModel,
  }: {
    readonly command: ThreadProviderModesCommand;
    readonly readModel: OrchestrationReadModel;
  }): Effect.fn.Return<Omit<OrchestrationEvent, "sequence">, OrchestrationCommandInvariantError> {
    const thread = yield* requireThreadNotDeleting({
      readModel,
      command,
      threadId: command.threadId,
    });
    if (
      command.type === "thread.provider-modes.confirm" &&
      (!providerModeSelectionsEqual(command.expected, thread.pendingSelection) ||
        (command.expectedSessionEpoch === null
          ? !providerModeSelectionsEqual(command.selection, thread.providerModeSelection)
          : !thread.session ||
            thread.session.status === "stopped" ||
            (thread.session.sessionEpoch ?? 0) !== command.expectedSessionEpoch))
    ) {
      return yield* new OrchestrationCommandInvariantError({
        commandType: command.type,
        detail: "The pending provider mode or active session has changed.",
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
      type: "thread.provider-modes-set",
      payload: {
        threadId: command.threadId,
        selection: command.selection,
        runtimeMode: command.runtimeMode,
        interactionMode: command.interactionMode,
        ...(command.type === "thread.provider-modes.confirm"
          ? { pendingSelection: null }
          : command.pendingSelection !== undefined
            ? { pendingSelection: command.pendingSelection }
            : {}),
        updatedAt: occurredAt,
      },
    };
  },
);
