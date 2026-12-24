/**
 * Decider cases for thread lifecycle commands:
 * create, delete, archive, unarchive, meta.update, runtime-mode.set, interaction-mode.set
 */
import {
  LOCAL_EXECUTION_TARGET_ID,
  type OrchestrationCommand,
  type OrchestrationEvent,
  type OrchestrationReadModel,
} from "@bigbud/contracts";
import { Effect } from "effect";

import {
  requireProjectNotDeleting,
  requireThread,
  requireThreadArchived,
  requireThreadAbsent,
  requireThreadNotArchived,
  requireThreadDeleting,
  requireThreadNotDeleting,
} from "./commandInvariants.ts";
import { OrchestrationCommandInvariantError } from "./Errors.ts";
import { nowIso, withEventBase } from "./deciderHelpers.ts";
import { resolveProviderSessionExecutionTargets } from "../provider/providerSessionExecutionTargets.ts";
import { downgradeMuseInheritedRuntimeMode } from "../provider/Layers/Muse/Provider.permissions.ts";
import { noteThreadTitleCommand } from "../orchestration-tools/ThreadTitleLock.ts";
import { seedMessageEvent } from "./deciderThreads.lifecycle.seed.ts";
import { decideThreadPinCommand } from "./deciderThreads.pin.ts";
import { makeThreadDeletedPayload } from "./deciderThreads.lifecycle.delete.ts";
import { retentionDeletionMode } from "../deletion/Services/ThreadDeletion.mode.ts";

/** Maximum number of seed messages accepted on `thread.create` to prevent write amplification. */
const MAX_SEED_MESSAGES = 200;

export type ThreadLifecycleCommand = Extract<
  OrchestrationCommand,
  {
    type:
      | "thread.create"
      | "thread.delete"
      | "thread.delete.finalize"
      | "thread.delete.abort"
      | "thread.retention-delete"
      | "thread.archive"
      | "thread.unarchive"
      | "thread.pin"
      | "thread.unpin"
      | "thread.pin.migrate"
      | "thread.meta.update"
      | "thread.runtime-mode.set"
      | "thread.interaction-mode.set";
  }
>;

export const decideThreadLifecycleCommand = Effect.fn("decideThreadLifecycleCommand")(function* ({
  command,
  readModel,
}: {
  readonly command: ThreadLifecycleCommand;
  readonly readModel: OrchestrationReadModel;
}): Effect.fn.Return<
  Omit<OrchestrationEvent, "sequence"> | ReadonlyArray<Omit<OrchestrationEvent, "sequence">>,
  OrchestrationCommandInvariantError
> {
  switch (command.type) {
    case "thread.create": {
      yield* requireProjectNotDeleting({
        readModel,
        command,
        projectId: command.projectId,
      });
      const project = readModel.projects.find((entry) => entry.id === command.projectId);
      yield* requireThreadAbsent({
        readModel,
        command,
        threadId: command.threadId,
      });
      if (command.parentThread !== undefined) {
        const parentThread = yield* requireThread({
          readModel,
          command,
          threadId: command.parentThread.threadId,
        });
        if (
          command.parentThread.projectId === undefined ||
          parentThread.projectId !== command.parentThread.projectId
        ) {
          return yield* new OrchestrationCommandInvariantError({
            commandType: command.type,
            detail: `Parent thread '${command.parentThread.threadId}' must belong to referenced project '${command.parentThread.projectId ?? "unknown"}'.`,
          });
        }
      }
      const executionTargets = resolveProviderSessionExecutionTargets({
        providerRuntimeExecutionTargetId: command.providerRuntimeExecutionTargetId,
        workspaceExecutionTargetId: command.workspaceExecutionTargetId,
        executionTargetId: command.executionTargetId,
        defaultProviderRuntimeExecutionTargetId:
          project?.providerRuntimeExecutionTargetId ??
          project?.executionTargetId ??
          LOCAL_EXECUTION_TARGET_ID,
        defaultWorkspaceExecutionTargetId:
          project?.workspaceExecutionTargetId ??
          project?.executionTargetId ??
          LOCAL_EXECUTION_TARGET_ID,
      });
      // A Muse thread created from the global default must not be born
      // stuck in unqualified full-access (see Provider.permissions.ts).
      const createdRuntimeMode =
        command.modelSelection.provider === "muse"
          ? downgradeMuseInheritedRuntimeMode(command.runtimeMode)
          : command.runtimeMode;
      const createdEvent: Omit<OrchestrationEvent, "sequence"> = {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        }),
        type: "thread.created",
        payload: {
          threadId: command.threadId,
          projectId: command.projectId,
          title: command.title,
          purpose: command.purpose ?? "standard",
          ...executionTargets,
          modelSelection: command.modelSelection,
          runtimeMode: createdRuntimeMode,
          interactionMode: command.interactionMode,
          // A Muse downgrade changes the level, so the selection no longer matches it.
          ...(command.providerModeSelection && createdRuntimeMode === command.runtimeMode
            ? { providerModeSelection: command.providerModeSelection }
            : {}),
          branch: command.branch,
          worktreePath: command.worktreePath,
          ...(command.parentThread !== undefined ? { parentThread: command.parentThread } : {}),
          createdAt: command.createdAt,
          updatedAt: command.createdAt,
        },
      };
      if (!command.seedMessages || command.seedMessages.length === 0) {
        return createdEvent;
      }
      if (command.seedMessages.length > MAX_SEED_MESSAGES) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: `seedMessages length ${command.seedMessages.length} exceeds the maximum of ${MAX_SEED_MESSAGES}.`,
        });
      }
      return [
        createdEvent,
        ...command.seedMessages.map((message) => seedMessageEvent({ command, message, readModel })),
      ];
    }

    case "thread.delete": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      const occurredAt = nowIso();
      return {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        }),
        type: "thread.deletion-requested",
        payload: {
          threadId: command.threadId,
          mode: "single",
          deletingAt: occurredAt,
        },
      };
    }

    case "thread.retention-delete": {
      return {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        }),
        type: "thread.deletion-requested",
        payload: {
          threadId: command.threadId,
          mode: retentionDeletionMode(command.selectionMode),
          deletingAt: command.createdAt,
        },
      };
    }

    case "thread.delete.finalize": {
      yield* requireThreadDeleting({
        readModel,
        command,
        threadId: command.threadId,
      });
      return {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        }),
        type: "thread.deleted",
        payload: makeThreadDeletedPayload(command),
      };
    }

    case "thread.delete.abort": {
      yield* requireThreadDeleting({
        readModel,
        command,
        threadId: command.threadId,
      });
      return {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        }),
        type: "thread.deletion-failed",
        payload: {
          threadId: command.threadId,
          ...(command.reason !== undefined ? { reason: command.reason } : {}),
          ...(command.initiator !== undefined ? { initiator: command.initiator } : {}),
          updatedAt: command.createdAt,
        },
      };
    }

    case "thread.archive": {
      yield* requireThreadNotDeleting({
        readModel,
        command,
        threadId: command.threadId,
      });
      yield* requireThreadNotArchived({
        readModel,
        command,
        threadId: command.threadId,
      });
      const occurredAt = nowIso();
      return {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        }),
        type: "thread.archived",
        payload: {
          threadId: command.threadId,
          archivedAt: occurredAt,
          updatedAt: occurredAt,
        },
      };
    }

    case "thread.unarchive": {
      yield* requireThreadNotDeleting({
        readModel,
        command,
        threadId: command.threadId,
      });
      yield* requireThreadArchived({
        readModel,
        command,
        threadId: command.threadId,
      });
      const occurredAt = nowIso();
      return {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        }),
        type: "thread.unarchived",
        payload: {
          threadId: command.threadId,
          updatedAt: occurredAt,
        },
      };
    }

    case "thread.pin":
    case "thread.unpin":
    case "thread.pin.migrate":
      return yield* decideThreadPinCommand({ command, readModel });

    case "thread.meta.update": {
      yield* requireThreadNotDeleting({
        readModel,
        command,
        threadId: command.threadId,
      });
      noteThreadTitleCommand({
        threadId: command.threadId,
        commandId: command.commandId,
        ...(command.title !== undefined ? { title: command.title } : {}),
      });
      const occurredAt = nowIso();
      const executionTargets = resolveProviderSessionExecutionTargets({
        providerRuntimeExecutionTargetId: command.providerRuntimeExecutionTargetId,
        workspaceExecutionTargetId: command.workspaceExecutionTargetId,
        executionTargetId: command.executionTargetId,
      });
      return {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        }),
        type: "thread.meta-updated",
        payload: {
          threadId: command.threadId,
          ...(command.title !== undefined ? { title: command.title } : {}),
          ...(command.elevatorSummary !== undefined
            ? { elevatorSummary: command.elevatorSummary }
            : {}),
          ...(command.elevatorSummaryMessageCount !== undefined
            ? { elevatorSummaryMessageCount: command.elevatorSummaryMessageCount }
            : {}),
          ...(command.providerRuntimeExecutionTargetId !== undefined ||
          command.workspaceExecutionTargetId !== undefined ||
          command.executionTargetId !== undefined
            ? executionTargets
            : {}),
          ...(command.modelSelection !== undefined
            ? { modelSelection: command.modelSelection }
            : {}),
          ...(command.branch !== undefined ? { branch: command.branch } : {}),
          ...(command.worktreePath !== undefined ? { worktreePath: command.worktreePath } : {}),
          updatedAt: occurredAt,
        },
      };
    }
    case "thread.runtime-mode.set": {
      yield* requireThreadNotDeleting({
        readModel,
        command,
        threadId: command.threadId,
      });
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
          runtimeMode: command.runtimeMode,
          updatedAt: occurredAt,
        },
      };
    }

    case "thread.interaction-mode.set": {
      yield* requireThreadNotDeleting({
        readModel,
        command,
        threadId: command.threadId,
      });
      const occurredAt = nowIso();
      return {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        }),
        type: "thread.interaction-mode-set",
        payload: {
          threadId: command.threadId,
          interactionMode: command.interactionMode,
          updatedAt: occurredAt,
        },
      };
    }
  }
});
