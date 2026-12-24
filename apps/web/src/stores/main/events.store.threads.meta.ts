import { type OrchestrationEvent } from "@bigbud/contracts";
import { legacyModeSelectionResetFor } from "@bigbud/shared/providerModes";
import { accessFollowsParentFor } from "@bigbud/shared/threadAccess";

import { normalizeModelSlug } from "./mappers.store";
import { type AppState } from "./main.store";
import { buildLatestTurn, updateThreadState } from "./helpers.store";
import { prependSidebarPinnedThreadId, removeSidebarThreadId } from "./helpers.sidebar.store";
import { applyActiveThreadCountTransition } from "./helpers.projectThreadCount.store";
import { applyThreadOrganizationEvent } from "./helpers.organization.store";
import {
  clearPendingTurnStartRequest,
  requestTurnStart,
} from "./events.store.threads.turnStartRequest";

function applyLifecycleThreadUpdate(
  state: AppState,
  nextState: AppState,
  threadId: string,
): AppState {
  const previous = state.threads.find((thread) => thread.id === threadId);
  const next = nextState.threads.find((thread) => thread.id === threadId);
  const projects = applyActiveThreadCountTransition(nextState.projects, previous, next);
  return projects === nextState.projects ? nextState : { ...nextState, projects };
}

function resolveSyncedElevatorSummary(thread: {
  readonly title: string;
  readonly elevatorSummary?: string | null;
  readonly elevatorSummaryMessageCount?: number;
  readonly nextTitle?: string;
}) {
  if ((thread.elevatorSummaryMessageCount ?? 0) !== 0) {
    return {};
  }
  if ((thread.elevatorSummary ?? null) !== thread.title) {
    return {};
  }
  return {
    elevatorSummary: thread.nextTitle ?? thread.title,
  };
}

export function applyThreadMetaEvent(
  state: AppState,
  event: OrchestrationEvent,
): AppState | undefined {
  switch (event.type) {
    case "thread.deletion-requested": {
      const nextState = updateThreadState(state, event.payload.threadId, (thread) => ({
        ...thread,
        deletingAt: event.payload.deletingAt,
        updatedAt: event.payload.deletingAt,
      }));
      return applyLifecycleThreadUpdate(state, nextState, event.payload.threadId);
    }

    case "thread.deletion-failed": {
      const nextState = updateThreadState(state, event.payload.threadId, (thread) => ({
        ...thread,
        deletingAt: null,
        updatedAt: event.payload.updatedAt,
      }));
      return applyLifecycleThreadUpdate(state, nextState, event.payload.threadId);
    }

    case "thread.archived": {
      const nextState = updateThreadState(state, event.payload.threadId, (thread) => ({
        ...thread,
        archivedAt: event.payload.archivedAt,
        updatedAt: event.payload.updatedAt,
      }));
      return applyLifecycleThreadUpdate(
        state,
        {
          ...nextState,
          sidebarRecentThreadIds: removeSidebarThreadId(
            nextState.sidebarRecentThreadIds,
            event.payload.threadId,
          ),
          sidebarPinnedThreadIds: removeSidebarThreadId(
            nextState.sidebarPinnedThreadIds,
            event.payload.threadId,
          ),
        },
        event.payload.threadId,
      );
    }

    case "thread.unarchived": {
      const nextState = updateThreadState(state, event.payload.threadId, (thread) => ({
        ...thread,
        archivedAt: null,
        updatedAt: event.payload.updatedAt,
      }));
      return applyLifecycleThreadUpdate(state, nextState, event.payload.threadId);
    }

    case "thread.pinned": {
      const nextState = updateThreadState(state, event.payload.threadId, (thread) => ({
        ...thread,
        pinnedAt: event.payload.pinnedAt,
        updatedAt: event.payload.updatedAt,
      }));
      return {
        ...nextState,
        sidebarPinnedThreadIds:
          nextState.sidebarThreadsById[event.payload.threadId] !== undefined
            ? prependSidebarPinnedThreadId(nextState.sidebarPinnedThreadIds, event.payload.threadId)
            : nextState.sidebarPinnedThreadIds,
      };
    }

    case "thread.unpinned": {
      const nextState = updateThreadState(state, event.payload.threadId, (thread) => ({
        ...thread,
        pinnedAt: null,
        updatedAt: event.payload.updatedAt,
      }));
      return {
        ...nextState,
        sidebarPinnedThreadIds: removeSidebarThreadId(
          nextState.sidebarPinnedThreadIds,
          event.payload.threadId,
        ),
      };
    }

    case "thread.meta-updated": {
      return updateThreadState(state, event.payload.threadId, (thread) => {
        const nextThread = {
          ...thread,
          ...(event.payload.title !== undefined ? { title: event.payload.title } : {}),
          ...(event.payload.elevatorSummary !== undefined
            ? { elevatorSummary: event.payload.elevatorSummary }
            : {}),
          ...(event.payload.elevatorSummaryMessageCount !== undefined
            ? { elevatorSummaryMessageCount: event.payload.elevatorSummaryMessageCount }
            : {}),
          ...(event.payload.providerRuntimeExecutionTargetId !== undefined
            ? { providerRuntimeExecutionTargetId: event.payload.providerRuntimeExecutionTargetId }
            : {}),
          ...(event.payload.workspaceExecutionTargetId !== undefined
            ? { workspaceExecutionTargetId: event.payload.workspaceExecutionTargetId }
            : {}),
          ...(event.payload.executionTargetId !== undefined
            ? { executionTargetId: event.payload.executionTargetId }
            : {}),
          ...(event.payload.modelSelection !== undefined
            ? { modelSelection: normalizeModelSlug(event.payload.modelSelection) }
            : {}),
          ...(event.payload.branch !== undefined ? { branch: event.payload.branch } : {}),
          ...(event.payload.worktreePath !== undefined
            ? { worktreePath: event.payload.worktreePath }
            : {}),
          updatedAt: event.payload.updatedAt,
        };
        return {
          ...nextThread,
          ...(event.payload.elevatorSummary === undefined &&
          event.payload.elevatorSummaryMessageCount === undefined
            ? resolveSyncedElevatorSummary({
                title: thread.title,
                elevatorSummary: thread.elevatorSummary ?? null,
                elevatorSummaryMessageCount: thread.elevatorSummaryMessageCount ?? 0,
                ...(event.payload.title !== undefined ? { nextTitle: event.payload.title } : {}),
              })
            : {}),
        };
      });
    }

    case "thread.provider-modes-set": {
      return updateThreadState(state, event.payload.threadId, (thread) => ({
        ...thread,
        providerModeSelection: event.payload.selection,
        pendingSelection: event.payload.pendingSelection ?? null,
        runtimeMode: event.payload.runtimeMode,
        interactionMode: event.payload.interactionMode,
        ...accessFollowsParentFor(event.payload.accessSource),
        updatedAt: event.payload.updatedAt,
      }));
    }

    case "thread.runtime-mode-set": {
      return updateThreadState(state, event.payload.threadId, (thread) => ({
        ...thread,
        ...legacyModeSelectionResetFor(thread, { runtimeMode: event.payload.runtimeMode }),
        runtimeMode: event.payload.runtimeMode,
        ...accessFollowsParentFor(event.payload.accessSource),
        updatedAt: event.payload.updatedAt,
      }));
    }

    case "thread.interaction-mode-set": {
      return updateThreadState(state, event.payload.threadId, (thread) => ({
        ...thread,
        ...legacyModeSelectionResetFor(thread, {
          interactionMode: event.payload.interactionMode,
        }),
        interactionMode: event.payload.interactionMode,
        updatedAt: event.payload.updatedAt,
      }));
    }

    case "thread.turn-start-requested": {
      return updateThreadState(state, event.payload.threadId, (thread) => ({
        ...thread,
        ...(event.payload.modelSelection !== undefined
          ? { modelSelection: normalizeModelSlug(event.payload.modelSelection) }
          : {}),
        ...legacyModeSelectionResetFor(thread, {
          runtimeMode: event.payload.runtimeMode,
          interactionMode: event.payload.interactionMode,
        }),
        runtimeMode: event.payload.runtimeMode,
        interactionMode: event.payload.interactionMode,
        ...(event.payload.releaseEmptyQueueHold ? { queueHold: false } : {}),
        pendingSourceProposedPlan: event.payload.sourceProposedPlan,
        turnStartRequest: requestTurnStart(event.payload.messageId, event.payload.createdAt),
        updatedAt: event.occurredAt,
      }));
    }

    case "thread.organization-updated":
      return applyThreadOrganizationEvent(state, event);

    case "thread.recovery-updated": {
      return updateThreadState(state, event.payload.threadId, (thread) => ({
        ...thread,
        recovery: event.payload.recovery,
      }));
    }

    case "thread.turn-interrupt-requested": {
      return updateThreadState(state, event.payload.threadId, (current) => {
        // An interrupt abandons a turn start that has not begun yet.
        const turnStartRequest = clearPendingTurnStartRequest(current.turnStartRequest);
        const thread =
          turnStartRequest === current.turnStartRequest
            ? current
            : { ...current, turnStartRequest };
        const latestTurn = thread.latestTurn;
        if (
          event.payload.turnId === undefined ||
          latestTurn === null ||
          latestTurn.turnId !== event.payload.turnId
        ) {
          return thread;
        }
        return {
          ...thread,
          latestTurn: buildLatestTurn({
            previous: latestTurn,
            turnId: event.payload.turnId,
            state: "interrupted",
            requestedAt: latestTurn.requestedAt,
            startedAt: latestTurn.startedAt ?? event.payload.createdAt,
            completedAt: latestTurn.completedAt ?? event.payload.createdAt,
            assistantMessageId: latestTurn.assistantMessageId,
          }),
          updatedAt: event.occurredAt,
        };
      });
    }

    default:
      return undefined;
  }
}
