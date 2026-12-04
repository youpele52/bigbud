/**
 * Decider cases for project-scoped commands.
 *
 * Handles: project.create, project.meta.update, project.delete
 */
import { isTransportOnlyTargetChange } from "../ssh/sshExecutionTarget.transport.ts";
import {
  BUILT_IN_CHATS_PROJECT_ID,
  LOCAL_EXECUTION_TARGET_ID,
  type OrchestrationCommand,
  type OrchestrationEvent,
  type OrchestrationReadModel,
} from "@bigbud/contracts";
import { Effect } from "effect";

import { OrchestrationCommandInvariantError } from "./Errors.ts";
import { resolveProviderSessionExecutionTargets } from "../provider/providerSessionExecutionTargets.ts";
import {
  listThreadsByProjectId,
  requireProjectAbsent,
  requireProjectDeleting,
  requireProjectNotDeleting,
  requireProjectRevision,
  requireProjectThreadsIdle,
  requireProjectWorkspaceAvailable,
  requireProjectWorktreesVerified,
} from "./commandInvariants.ts";
import { nowIso, withEventBase } from "./deciderHelpers.ts";
import {
  requireProjectWorkspaceChangeSafe,
  requireSshWorkspaceRootAdmitted,
} from "./ProjectWorkspace.invariants.ts";
import { resolveProjectDeletionRequests } from "../deletion/Services/ThreadDeletion.ts";

export const decideProjectCommand = Effect.fn("decideProjectCommand")(function* ({
  command,
  readModel,
}: {
  readonly command: Extract<
    OrchestrationCommand,
    {
      type:
        | "project.create"
        | "project.meta.update"
        | "project.reconfigure"
        | "project.delete"
        | "project.delete.finalize"
        | "project.delete.abort";
    }
  >;
  readonly readModel: OrchestrationReadModel;
}): Effect.fn.Return<
  Omit<OrchestrationEvent, "sequence"> | ReadonlyArray<Omit<OrchestrationEvent, "sequence">>,
  OrchestrationCommandInvariantError
> {
  switch (command.type) {
    case "project.create": {
      const executionTargets = resolveProviderSessionExecutionTargets({
        providerRuntimeExecutionTargetId: command.providerRuntimeExecutionTargetId,
        workspaceExecutionTargetId: command.workspaceExecutionTargetId,
        executionTargetId: command.executionTargetId,
        defaultProviderRuntimeExecutionTargetId: LOCAL_EXECUTION_TARGET_ID,
        defaultWorkspaceExecutionTargetId: LOCAL_EXECUTION_TARGET_ID,
      });
      yield* requireProjectAbsent({
        readModel,
        command,
        projectId: command.projectId,
        workspaceRoot: command.workspaceRoot,
        workspaceExecutionTargetId: executionTargets.workspaceExecutionTargetId,
      });
      yield* requireSshWorkspaceRootAdmitted({
        commandType: command.type,
        workspaceExecutionTargetId: executionTargets.workspaceExecutionTargetId,
        workspaceRoot: command.workspaceRoot,
      });

      return {
        ...withEventBase({
          aggregateKind: "project",
          aggregateId: command.projectId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        }),
        type: "project.created",
        payload: {
          projectId: command.projectId,
          title: command.title,
          ...executionTargets,
          workspaceRoot: command.workspaceRoot,
          defaultModelSelection: command.defaultModelSelection ?? null,
          scripts: [],
          createdAt: command.createdAt,
          updatedAt: command.createdAt,
        },
      };
    }

    case "project.meta.update": {
      const project = readModel.projects.find((entry) => entry.id === command.projectId);
      const targetChanged =
        (command.providerRuntimeExecutionTargetId !== undefined &&
          command.providerRuntimeExecutionTargetId !== project?.providerRuntimeExecutionTargetId) ||
        (command.workspaceExecutionTargetId !== undefined &&
          command.workspaceExecutionTargetId !== project?.workspaceExecutionTargetId) ||
        (command.executionTargetId !== undefined &&
          command.executionTargetId !== project?.executionTargetId);
      if (targetChanged) {
        return yield* Effect.fail(
          new OrchestrationCommandInvariantError({
            commandType: command.type,
            detail: "Use project.reconfigure to change project execution targets safely.",
          }),
        );
      }
      if (command.workspaceRoot !== undefined) {
        yield* requireSshWorkspaceRootAdmitted({
          commandType: command.type,
          workspaceExecutionTargetId:
            project?.workspaceExecutionTargetId ?? project?.executionTargetId,
          workspaceRoot: command.workspaceRoot,
        });
        yield* requireProjectWorkspaceChangeSafe({
          command,
          readModel,
          projectId: command.projectId,
          workspaceRoot: command.workspaceRoot,
        });
      }
      yield* requireProjectNotDeleting({
        readModel,
        command,
        projectId: command.projectId,
      });
      const occurredAt = nowIso();
      const executionTargets = resolveProviderSessionExecutionTargets({
        providerRuntimeExecutionTargetId: command.providerRuntimeExecutionTargetId,
        workspaceExecutionTargetId: command.workspaceExecutionTargetId,
        executionTargetId: command.executionTargetId,
      });
      return {
        ...withEventBase({
          aggregateKind: "project",
          aggregateId: command.projectId,
          occurredAt,
          commandId: command.commandId,
        }),
        type: "project.meta-updated",
        payload: {
          projectId: command.projectId,
          ...(command.title !== undefined ? { title: command.title } : {}),
          ...(command.providerRuntimeExecutionTargetId !== undefined ||
          command.workspaceExecutionTargetId !== undefined ||
          command.executionTargetId !== undefined
            ? executionTargets
            : {}),
          ...(command.workspaceRoot !== undefined ? { workspaceRoot: command.workspaceRoot } : {}),
          ...(command.defaultModelSelection !== undefined
            ? { defaultModelSelection: command.defaultModelSelection }
            : {}),
          ...(command.scripts !== undefined ? { scripts: command.scripts } : {}),
          updatedAt: occurredAt,
        },
      };
    }

    case "project.reconfigure": {
      yield* requireProjectWorkspaceChangeSafe({
        command,
        readModel,
        projectId: command.projectId,
        workspaceRoot: command.workspaceRoot,
      });
      yield* requireSshWorkspaceRootAdmitted({
        commandType: command.type,
        workspaceExecutionTargetId: command.workspaceExecutionTargetId,
        workspaceRoot: command.workspaceRoot,
      });
      const previousProject = readModel.projects.find((entry) => entry.id === command.projectId);
      const previousWorkspaceTarget =
        previousProject?.workspaceExecutionTargetId ?? previousProject?.executionTargetId;
      // Switching only the SSH transport keeps the same host and folder: not a folder change.
      const workspaceChanged =
        previousProject?.workspaceRoot !== command.workspaceRoot ||
        (command.workspaceExecutionTargetId !== previousWorkspaceTarget &&
          !isTransportOnlyTargetChange(
            previousWorkspaceTarget,
            command.workspaceExecutionTargetId,
          ));
      yield* requireProjectNotDeleting({
        readModel,
        command,
        projectId: command.projectId,
      });
      yield* requireProjectThreadsIdle({
        readModel,
        command,
        projectId: command.projectId,
      });
      yield* requireProjectRevision({
        readModel,
        command,
        projectId: command.projectId,
        expectedUpdatedAt: command.expectedUpdatedAt,
      });
      yield* requireProjectWorktreesVerified({
        readModel,
        command,
        projectId: command.projectId,
        verifiedWorktreePaths: command.verifiedWorktreePaths,
      });
      yield* requireProjectWorkspaceAvailable({
        readModel,
        command,
        projectId: command.projectId,
        workspaceRoot: command.workspaceRoot,
        workspaceExecutionTargetId: command.workspaceExecutionTargetId,
      });
      const occurredAt = nowIso();
      const activeThreads = listThreadsByProjectId(readModel, command.projectId).filter(
        (thread) => thread.deletedAt === null,
      );
      return [
        {
          ...withEventBase({
            aggregateKind: "project",
            aggregateId: command.projectId,
            occurredAt,
            commandId: command.commandId,
          }),
          type: "project.meta-updated" as const,
          payload: {
            projectId: command.projectId,
            title: command.title,
            providerRuntimeExecutionTargetId: command.providerRuntimeExecutionTargetId,
            workspaceExecutionTargetId: command.workspaceExecutionTargetId,
            executionTargetId: command.executionTargetId,
            workspaceRoot: command.workspaceRoot,
            ...(workspaceChanged
              ? {
                  workspaceKind: "external" as const,
                  previousWorkspaceRoot:
                    previousProject?.previousWorkspaceRoot ??
                    previousProject?.workspaceRoot ??
                    null,
                }
              : {}),
            updatedAt: occurredAt,
          },
        },
        ...activeThreads.map((thread) =>
          Object.assign(
            withEventBase({
              aggregateKind: "thread" as const,
              aggregateId: thread.id,
              occurredAt,
              commandId: command.commandId,
            }),
            {
              type: "thread.meta-updated" as const,
              payload: {
                threadId: thread.id,
                providerRuntimeExecutionTargetId: command.providerRuntimeExecutionTargetId,
                workspaceExecutionTargetId: command.workspaceExecutionTargetId,
                executionTargetId: command.executionTargetId,
                updatedAt: occurredAt,
              },
            },
          ),
        ),
      ];
    }

    case "project.delete": {
      if (command.projectId === BUILT_IN_CHATS_PROJECT_ID) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: "The built-in Chats project cannot be deleted.",
        });
      }
      yield* requireProjectNotDeleting({
        readModel,
        command,
        projectId: command.projectId,
      });
      const occurredAt = nowIso();
      const deletionRequests = resolveProjectDeletionRequests(command.projectId, readModel.threads);
      return [
        ...deletionRequests.map((thread) =>
          Object.assign(
            withEventBase({
              aggregateKind: "thread",
              aggregateId: thread.id,
              occurredAt,
              commandId: command.commandId,
            }),
            {
              type: "thread.deletion-requested" as const,
              payload: {
                threadId: thread.id,
                mode: "subtree" as const,
                origin: "project-cascade" as const,
                deletingAt: occurredAt,
              },
            },
          ),
        ),
        {
          ...withEventBase({
            aggregateKind: "project",
            aggregateId: command.projectId,
            occurredAt,
            commandId: command.commandId,
          }),
          type: "project.deletion-requested",
          payload: {
            projectId: command.projectId,
            deletingAt: occurredAt,
          },
        },
      ];
    }

    case "project.delete.finalize": {
      yield* requireProjectDeleting({
        readModel,
        command,
        projectId: command.projectId,
      });
      const remainingThreads = listThreadsByProjectId(readModel, command.projectId).filter(
        (thread) => thread.deletedAt === null,
      );
      if (remainingThreads.length > 0) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: `Project '${command.projectId}' cannot be deleted while it still has ${remainingThreads.length} active thread(s).`,
        });
      }
      return {
        ...withEventBase({
          aggregateKind: "project",
          aggregateId: command.projectId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        }),
        type: "project.deleted",
        payload: {
          projectId: command.projectId,
          deletedAt: command.createdAt,
        },
      };
    }

    case "project.delete.abort": {
      yield* requireProjectDeleting({
        readModel,
        command,
        projectId: command.projectId,
      });
      return {
        ...withEventBase({
          aggregateKind: "project",
          aggregateId: command.projectId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        }),
        type: "project.deletion-failed",
        payload: {
          projectId: command.projectId,
          updatedAt: command.createdAt,
        },
      };
    }
  }
});
