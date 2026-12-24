/**
 * SQL projection of a thread's provider-mode selection and the legacy mode events.
 *
 * Mirrors `projectorThreadProviderModes.ts`: a legacy Access or Mode change that
 * actually changes a value clears the stored selection to null.
 *
 * @module ProjectionPipeline.projector.threadProviderModes
 */
import type { OrchestrationEvent } from "@bigbud/contracts/orchestration/orchestration.events.ts";
import { Effect } from "effect";
import * as Option from "effect/Option";

import type { ProjectionThreadRepositoryShape } from "../../persistence/Services/ProjectionThreads.ts";
import { legacyModeSelectionResetFor } from "@bigbud/shared/providerModes";
import { accessFollowsParentFor } from "@bigbud/shared/threadAccess";

/** Projects mode events; returns true when the event was handled. */
export const projectThreadProviderModesEvent = Effect.fn("projectThreadProviderModesEvent")(
  function* (input: {
    readonly event: OrchestrationEvent;
    readonly repository: ProjectionThreadRepositoryShape;
  }) {
    const { event, repository } = input;
    if (
      event.type !== "thread.provider-modes-set" &&
      event.type !== "thread.runtime-mode-set" &&
      event.type !== "thread.interaction-mode-set"
    ) {
      return false;
    }
    const existingRow = yield* repository.getById({ threadId: event.payload.threadId });
    if (Option.isNone(existingRow)) return true;
    const current = existingRow.value;
    switch (event.type) {
      case "thread.provider-modes-set":
        yield* repository.upsert({
          ...current,
          providerModeSelection: event.payload.selection,
          pendingSelection: event.payload.pendingSelection ?? null,
          runtimeMode: event.payload.runtimeMode,
          interactionMode: event.payload.interactionMode,
          ...accessFollowsParentFor(event.payload.accessSource),
          updatedAt: event.payload.updatedAt,
        });
        return true;
      case "thread.runtime-mode-set":
        yield* repository.upsert({
          ...current,
          ...legacyModeSelectionResetFor(current, { runtimeMode: event.payload.runtimeMode }),
          runtimeMode: event.payload.runtimeMode,
          ...accessFollowsParentFor(event.payload.accessSource),
          updatedAt: event.payload.updatedAt,
        });
        return true;
      case "thread.interaction-mode-set":
        yield* repository.upsert({
          ...current,
          ...legacyModeSelectionResetFor(current, {
            interactionMode: event.payload.interactionMode,
          }),
          interactionMode: event.payload.interactionMode,
          updatedAt: event.payload.updatedAt,
        });
        return true;
    }
  },
);
