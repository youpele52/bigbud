/**
 * Projector cases for a thread's provider-mode selection.
 *
 * A stored selection is authoritative only while it agrees with the two legacy values.
 * Any legacy Access or Mode event that actually changes a value clears it back to null
 * ("derive from the legacy values"), so older clients and server paths can never leave
 * a stale selection behind. The projector needs no provider groups for this.
 *
 * @module projectorThreadProviderModes
 */
import type {
  OrchestrationEvent,
  OrchestrationReadModel,
  OrchestrationThread,
  ProviderInteractionMode,
  RuntimeMode,
  ThreadId,
} from "@bigbud/contracts";
import { ThreadProviderModesSetPayload } from "@bigbud/contracts/orchestration/orchestration.events.providerModes.ts";
import { legacyModeSelectionResetFor } from "@bigbud/shared/providerModes";
import { accessFollowsParentFor } from "@bigbud/shared/threadAccess";
import { Effect } from "effect";

import type { OrchestrationProjectorDecodeError } from "./Errors.ts";
import { decodeForEvent, updateThread } from "./projectorHelpers.ts";

export function legacyModeSelectionReset(
  threads: ReadonlyArray<OrchestrationThread>,
  threadId: ThreadId,
  change: {
    readonly runtimeMode?: RuntimeMode;
    readonly interactionMode?: ProviderInteractionMode;
  },
): { readonly providerModeSelection?: null } {
  return legacyModeSelectionResetFor(
    threads.find((entry) => entry.id === threadId),
    change,
  );
}

export function projectThreadProviderModesSet(
  nextBase: OrchestrationReadModel,
  event: Extract<OrchestrationEvent, { type: "thread.provider-modes-set" }>,
): Effect.Effect<OrchestrationReadModel, OrchestrationProjectorDecodeError> {
  return decodeForEvent(ThreadProviderModesSetPayload, event.payload, event.type, "payload").pipe(
    // oxlint-disable-next-line no-map-spread -- Effect.map projects a single immutable read model.
    Effect.map((payload) => ({
      ...nextBase,
      threads: updateThread(nextBase.threads, payload.threadId, {
        providerModeSelection: payload.selection,
        pendingSelection: payload.pendingSelection ?? null,
        runtimeMode: payload.runtimeMode,
        interactionMode: payload.interactionMode,
        ...accessFollowsParentFor(payload.accessSource),
        updatedAt: payload.updatedAt,
      }),
    })),
  );
}
