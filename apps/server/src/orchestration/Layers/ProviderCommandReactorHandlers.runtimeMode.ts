import { applyLiveProviderModes } from "./ProviderCommandReactorHandlers.providerModes.ts";
import { Effect } from "effect";
import type { ProviderIntentEvent } from "./ProviderCommandReactorHandlers.events.ts";
import type { SessionOpServices } from "./ProviderCommandReactorSessionOps.types.ts";
import { ensureSessionForThread } from "./ProviderCommandReactorSessionOps.ts";

/**
 * Reconfigure a live runtime mode while retaining the previous session on failure.
 * Provider-mode selections take the same path: the session restarts only when the
 * derived runtime mode differs from the live one; other changes apply on the next turn.
 */
export function processRuntimeModeSet(
  services: SessionOpServices,
  event: Extract<
    ProviderIntentEvent,
    { type: "thread.runtime-mode-set" | "thread.provider-modes-set" }
  >,
) {
  return Effect.gen(function* () {
    // Confirmation and rollback events already reflect the adapter result.
    if (event.type === "thread.provider-modes-set" && event.payload.pendingSelection === null)
      return;
    if (event.commandId?.startsWith("server:agent-mode-observed:")) return;
    const thread = yield* services.resolveThread(event.payload.threadId);
    if (!thread?.session || thread.session.status === "stopped") return;
    if (
      event.type === "thread.provider-modes-set" &&
      (yield* applyLiveProviderModes(
        services,
        thread,
        event.occurredAt,
        ensureSessionForThread(services),
      ))
    )
      return;
    const previousSession = thread.session;
    const cachedModelSelection = services.threadModelSelections.get(event.payload.threadId);
    yield* ensureSessionForThread(services)(
      event.payload.threadId,
      event.occurredAt,
      cachedModelSelection !== undefined ? { modelSelection: cachedModelSelection } : {},
    ).pipe(
      Effect.catchCause((cause) =>
        Effect.gen(function* () {
          yield* services.setThreadSession({
            threadId: event.payload.threadId,
            session: previousSession,
            createdAt: event.occurredAt,
            expectedSessionEpoch: (previousSession.sessionEpoch ?? 0) + 1,
          });
          return yield* Effect.failCause(cause);
        }),
      ),
    );
  });
}
