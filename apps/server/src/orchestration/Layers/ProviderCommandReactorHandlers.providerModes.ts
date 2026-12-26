import { EventId, type OrchestrationThread } from "@bigbud/contracts";
import { providerModeSelectionsEqual } from "@bigbud/shared/providerModes";
import { isIsolatedClaudeCursor } from "../../provider/Layers/Claude/Adapter.destination.ts";
import { ProviderValidationError } from "../../provider/Errors.ts";
import { Effect, Exit } from "effect";
import {
  currentModeGroups,
  checkedProviderModes,
  restrictedModes,
} from "../providerModeGroups.current.ts";
import { serverCommandId } from "./ProviderCommandReactorHelpers.ts";
import type { SessionOpServices } from "./ProviderCommandReactorSessionOps.types.ts";
import { ongoingProviderWorkError } from "./ProviderCommandReactorSessionOps.settings.ts";

/** A completion is conditional on the original selection still being pending. */
export const applyLiveProviderModes = Effect.fn("applyLiveProviderModes")(function* (
  services: SessionOpServices,
  thread: OrchestrationThread,
  createdAt: string,
  restart: ReturnType<
    typeof import("./ProviderCommandReactorSessionOps.ts").ensureSessionForThread
  >,
) {
  const provider = thread.session?.providerName ?? thread.modelSelection.provider;
  if (
    provider !== "claudeAgent" &&
    provider !== "cliProxy" &&
    provider !== "cursor" &&
    provider !== "devin"
  )
    return false;
  const pending = thread.pendingSelection;
  const selection = pending ?? thread.providerModeSelection;
  const apply = services.providerService.setProviderModes;
  if (!apply || !selection || !thread.providerModeSelection) return false;
  const active = (yield* services.providerService.listSessions()).find(
    (candidate) => candidate.threadId === thread.id && candidate.provider === provider,
  );
  if (!active) return false;
  const busy = ongoingProviderWorkError(thread, active);
  if (busy) {
    if (pending) yield* revertPendingMode(services, thread, createdAt);
    return yield* busy;
  }
  if (
    (provider === "cursor" || provider === "devin") &&
    selection.access?.option !== "ask" &&
    selection.access?.option !== "full-access"
  )
    return false;
  const modes = checkedProviderModes(yield* currentModeGroups(provider), selection);
  if (!modes) {
    if (pending) yield* revertPendingMode(services, thread, createdAt);
    else yield* warnUnconfirmed(services, thread, createdAt);
    return true;
  }
  let applyingEpoch = active.sessionEpoch ?? 0;
  if (
    !thread.session ||
    thread.session.status === "stopped" ||
    applyingEpoch !== (thread.session.sessionEpoch ?? 0)
  )
    return true;
  let result = yield* apply(active, { ...modes, providerModeSelection: selection }).pipe(
    Effect.timeout("10 seconds"),
    Effect.exit,
  );
  if (Exit.isSuccess(result) && !result.value) {
    if (!pending) return false;
    // Only bypass needs a launch flag, also when Plan sits on top of it. A reused session, isolated cursor or
    // completed startup alone is not proof of the requested native mode.
    if (
      (provider === "claudeAgent" || provider === "cliProxy") &&
      (selection.mode?.base ?? selection.mode?.option) === "bypassPermissions" &&
      active.runtimeMode !== modes.runtimeMode &&
      !isIsolatedClaudeCursor(active.resumeCursor)
    ) {
      const latest = yield* services.resolveThread(thread.id);
      if (
        !latest ||
        latest.session?.status === "stopped" ||
        latest.session?.sessionEpoch !== thread.session?.sessionEpoch ||
        !providerModeSelectionsEqual(latest.pendingSelection, pending) ||
        !providerModeSelectionsEqual(latest.providerModeSelection, thread.providerModeSelection)
      )
        return true;
      const restarted = yield* restart(thread.id, createdAt, {
        runtimeMode: modes.runtimeMode,
      }).pipe(Effect.exit);
      if (Exit.isFailure(restarted)) {
        yield* revertPendingMode(services, thread, createdAt);
        return yield* Effect.failCause(restarted.cause);
      }
      const replacement = (yield* services.providerService.listSessions()).find(
        (session) =>
          session.threadId === thread.id &&
          session.provider === provider &&
          (session.sessionEpoch ?? 0) > (active.sessionEpoch ?? 0),
      );
      if (replacement) {
        applyingEpoch = replacement.sessionEpoch ?? 0;
        result = yield* apply(replacement, { ...modes, providerModeSelection: selection }).pipe(
          Effect.timeout("10 seconds"),
          Effect.exit,
        );
        if (Exit.isFailure(result) || result.value?.runtimeMode !== modes.runtimeMode)
          yield* services.providerService.stopSession({
            threadId: thread.id,
            sessionEpoch: replacement.sessionEpoch ?? 0,
          });
      }
    }
  }
  const current = yield* services.resolveThread(thread.id);
  if (
    !current?.session ||
    current.session.status === "stopped" ||
    (current.session.sessionEpoch ?? 0) !== applyingEpoch ||
    !providerModeSelectionsEqual(current.pendingSelection, pending) ||
    !providerModeSelectionsEqual(current.providerModeSelection, thread.providerModeSelection)
  )
    return true;
  const failed = Exit.isFailure(result) || result.value?.runtimeMode !== modes.runtimeMode;
  if (failed && pending) {
    yield* revertPendingMode(services, thread, createdAt);
    return true;
  }
  if (pending) {
    yield* services.orchestrationEngine.dispatch({
      type: "thread.provider-modes.confirm",
      commandId: serverCommandId("provider-mode-confirm"),
      threadId: thread.id,
      expected: pending,
      expectedSessionEpoch: applyingEpoch,
      createdAt,
      selection: pending,
      ...modes,
    });
  }
  if (failed) {
    yield* warnUnconfirmed(services, thread, createdAt);
  } else if (
    thread.session &&
    thread.session.runtimeMode !== modes.runtimeMode &&
    current.session?.sessionEpoch === thread.session.sessionEpoch
  ) {
    yield* services.setThreadSession({
      threadId: thread.id,
      session: { ...thread.session, runtimeMode: modes.runtimeMode, updatedAt: createdAt },
      createdAt,
      expectedSessionEpoch: active.sessionEpoch ?? 0,
    });
  }
  return true;
});

type EnsureSession = Parameters<typeof applyLiveProviderModes>[3];

const revertPendingMode = Effect.fn("revertPendingMode")(function* (
  services: SessionOpServices,
  thread: OrchestrationThread,
  createdAt: string,
) {
  if (!thread.pendingSelection || !thread.providerModeSelection) return;
  const provider = thread.modelSelection.provider;
  if (provider === "kilocode") return;
  const previous =
    checkedProviderModes(yield* currentModeGroups(provider), thread.providerModeSelection) ??
    restrictedModes;
  yield* services.orchestrationEngine.dispatch({
    type: "thread.provider-modes.confirm",
    commandId: serverCommandId("provider-mode-revert"),
    threadId: thread.id,
    expected: thread.pendingSelection,
    expectedSessionEpoch: null,
    createdAt,
    selection: thread.providerModeSelection,
    ...previous,
  });
  yield* warnUnconfirmed(services, thread, createdAt);
});

// A server may have exited after persisting the request but before binding the session.
// Recreate the session at the confirmed level first. Never send a prompt with an
// unconfirmed grant, or silently change an explicitly captured queued prompt.
export const recoverPendingMode = Effect.fn("recoverPendingMode")(function* (
  services: SessionOpServices,
  thread: OrchestrationThread,
  createdAt: string,
  ensure: EnsureSession,
) {
  if (!thread.pendingSelection) return thread;
  const active = (yield* services.providerService.listSessions()).some(
    (session) =>
      session.threadId === thread.id &&
      (session.sessionEpoch ?? 0) === (thread.session?.sessionEpoch ?? 0),
  );
  if (!active) {
    const startup = yield* ensure(thread.id, createdAt).pipe(Effect.exit);
    if (Exit.isFailure(startup)) {
      const latest = yield* services.resolveThread(thread.id);
      if (
        latest &&
        providerModeSelectionsEqual(latest.pendingSelection, thread.pendingSelection) &&
        providerModeSelectionsEqual(latest.providerModeSelection, thread.providerModeSelection)
      )
        yield* revertPendingMode(services, latest, createdAt);
      return yield* Effect.failCause(startup.cause);
    }
  }
  const current = yield* services.resolveThread(thread.id);
  if (!current?.pendingSelection) return current;
  if (!providerModeSelectionsEqual(current.pendingSelection, thread.pendingSelection))
    return yield* new ProviderValidationError({
      operation: "recoverPendingMode",
      issue: "The requested mode changed. Try sending again.",
    });
  if (!(yield* applyLiveProviderModes(services, current, createdAt, ensure)))
    yield* revertPendingMode(services, current, createdAt);
  const confirmed = yield* services.resolveThread(thread.id);
  if (
    confirmed?.pendingSelection ||
    !providerModeSelectionsEqual(confirmed?.providerModeSelection, thread.pendingSelection)
  )
    return yield* new ProviderValidationError({
      operation: "recoverPendingMode",
      issue:
        "The provider did not confirm the requested mode. Check the mode before sending again.",
    });
  return confirmed;
});

const warnUnconfirmed = Effect.fn("warnUnconfirmed")(function* (
  services: SessionOpServices,
  thread: OrchestrationThread,
  createdAt: string,
) {
  yield* services.orchestrationEngine.dispatch({
    type: "thread.activity.append",
    commandId: serverCommandId("provider-mode-failed"),
    threadId: thread.id,
    createdAt,
    activity: {
      id: EventId.make(crypto.randomUUID()),
      tone: "info",
      kind: "provider.mode-change-failed",
      summary:
        "The provider did not confirm the requested mode. Check the current access before continuing.",
      payload: { severity: "warning" },
      turnId: null,
      createdAt,
    },
  });
});
