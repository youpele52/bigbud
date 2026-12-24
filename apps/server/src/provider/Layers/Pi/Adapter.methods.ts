import { holdUndispatchedInteraction } from "../../pendingInteractionAdmission.ts";
import { randomUUID } from "node:crypto";

import { ThreadId, TurnId } from "@bigbud/contracts/core/baseSchemas.ts";
import type { ProviderTurnStartResult } from "@bigbud/contracts/orchestration/provider.ts";
import { Effect } from "effect";

import { ProviderAdapterRequestError, ProviderAdapterValidationError } from "../../Errors.ts";
import type { PiAdapterShape } from "../../Services/Pi/Adapter.ts";
import { PROVIDER } from "./Adapter.types.ts";
import {
  appendPiAttachmentInstructions,
  applyModelSelection,
  buildResumeCursor,
} from "./Adapter.session.helpers.ts";
import { makePiSessionControlMethods } from "./Adapter.session.control.ts";
import { makeRespondToUserInput } from "./Adapter.methods.respondToUserInput.ts";
import { makePiStopThreadSubagents } from "./Adapter.methods.threadSubagentStop.ts";
import { requirePiSession } from "./Adapter.methods.session.ts";
import { createPiMethodSetup } from "./Adapter.methods.setup.ts";
import { makePiStartSession } from "./Adapter.methods.startSession.ts";
import type { PiAdapterMethodDependencies } from "./Adapter.methods.types.ts";
import { isPiProcessAlive, toMessage } from "./Adapter.utils.ts";
import { promptDispatchFailureClass } from "../../providerTurnDispatch.ts";
import { canReadManagedProviderPaths } from "../../../attachments/providerAttachments.managed.ts";
import {
  clearPiAwaitingAcceptance,
  releasePiAwaitedTurn,
  settleHandledPiPrompt,
  settlePiRunIfIdle,
} from "./Adapter.stream.settled.ts";
import { closePiProviderInitiatedTurn } from "./Adapter.stream.providerInitiatedTurn.ts";

export function makePiAdapterMethods(deps: PiAdapterMethodDependencies) {
  const { prepareAttachments, stopSessionRecord } = createPiMethodSetup({
    attachmentsDir: deps.attachmentsDir,
    emit: deps.emit,
    makeSyntheticEvent: deps.makeSyntheticEvent,
  });

  const requireSession = (threadId: ThreadId) => requirePiSession(deps.sessions, threadId);

  const startSession = makePiStartSession(deps);

  const sendTurn: PiAdapterShape["sendTurn"] = Effect.fn("sendTurn")(function* (input) {
    const session = yield* requireSession(input.threadId);

    if ((!input.input || input.input.trim().length === 0) && !input.attachments?.length) {
      return yield* new ProviderAdapterValidationError({
        provider: PROVIDER,
        operation: "sendTurn",
        issue: "Pi turns require input text or at least one image attachment.",
      });
    }

    const attachmentAwareInput = appendPiAttachmentInstructions({
      prompt: input.input ?? "",
      hasFileAttachments: (input.attachments ?? []).some(
        (attachment) => attachment.type === "file",
      ),
    });
    const prepared = yield* prepareAttachments(
      input.attachments ?? [],
      attachmentAwareInput,
      canReadManagedProviderPaths(session),
    );
    const images = prepared.attachments
      .filter(({ attachment }) => attachment.type === "image")
      .map(({ attachment, bytes }) => ({
        type: "image" as const,
        data: bytes.toString("base64"),
        mimeType: attachment.mimeType,
      }));

    if (input.modelSelection) {
      yield* applyModelSelection({ session, modelSelection: input.modelSelection });
    }

    if (session.pendingUserInputs.size > 0)
      return yield* holdUndispatchedInteraction(PROVIDER, session.sessionEpoch);
    // Only a turn Pi started on its own can be closed by a new prompt.
    const closedProviderTurn = yield* closePiProviderInitiatedTurn({ ...deps, session });
    const turnId = TurnId.make(`pi-turn-${randomUUID()}`);
    session.lastPlanFingerprint = undefined;
    const queuedWhileRunning = session.activeTurnId !== undefined;
    // Pi rejects a plain prompt while its own reply still streams.
    const steer = queuedWhileRunning || (closedProviderTurn && session.agentRunning);
    if (queuedWhileRunning) {
      session.queuedTurnIds.push(turnId);
    } else {
      session.activeTurnId = turnId;
      if (steer) {
        clearPiAwaitingAcceptance(session);
        session.awaitingAcceptanceTurnId = turnId;
      }
    }
    session.updatedAt = new Date().toISOString();
    session.turns.push({ id: turnId, items: [] });
    if (session.process.supportsAgentSettled) {
      (session.pendingPromptTurnIds ??= new Set()).add(turnId);
      (session.pendingPromptQueueStarts ??= new Map()).set(
        turnId,
        session.promptQueue?.sequence ?? 0,
      );
    }

    const aliveBeforeDispatch = isPiProcessAlive(session.process);
    let endedRunReleased = false;
    const response = yield* Effect.tryPromise({
      try: () =>
        session.process.request<{ disposition?: string }>({
          id: turnId,
          type: "prompt",
          message: prepared.text,
          ...(images.length > 0 ? { images } : {}),
          ...(steer ? { streamingBehavior: "steer" as const } : {}),
        }),
      catch: (cause) => {
        const failureClass = promptDispatchFailureClass({
          aliveBeforeDispatch,
          aliveAfterFailure: isPiProcessAlive(session.process),
        });
        return new ProviderAdapterRequestError({
          provider: PROVIDER,
          method: "prompt",
          detail: toMessage(cause, "Failed to send Pi turn."),
          ...(failureClass ? { failureClass } : {}),
          cause,
        });
      },
    }).pipe(
      Effect.tapError((error) =>
        Effect.logError("Pi prompt RPC request failed", {
          threadId: input.threadId,
          turnId,
          detail: error.detail,
        }),
      ),
      Effect.tapError(() =>
        Effect.sync(() => {
          session.pendingPromptTurnIds?.delete(turnId);
          session.pendingPromptQueueStarts?.delete(turnId);
          endedRunReleased = releasePiAwaitedTurn(session, turnId);
          if (queuedWhileRunning) {
            const queuedTurnIndex = session.queuedTurnIds.findIndex(
              (queuedTurnId) => queuedTurnId === turnId,
            );
            if (queuedTurnIndex !== -1) {
              session.queuedTurnIds.splice(queuedTurnIndex, 1);
            }
            const turnIndex = session.turns.findIndex((turn) => turn.id === turnId);
            if (turnIndex !== -1) {
              session.turns.splice(turnIndex, 1);
            }
            return;
          }
          session.activeTurnId = undefined;
          const turnIndex = session.turns.findIndex((turn) => turn.id === turnId);
          if (turnIndex !== -1) {
            session.turns.splice(turnIndex, 1);
          }
        }),
      ),
      Effect.tapError(
        Effect.fn("emitPiReadyAfterRejectedPrompt")(function* () {
          if (!endedRunReleased) return;
          yield* deps.emit([
            yield* deps.makeSyntheticEvent(
              session.threadId,
              session.sessionEpoch,
              "session.state.changed",
              { state: "ready", reason: "prompt.rejected" },
            ),
          ]);
        }),
      ),
    );

    const disposition = response.data?.disposition;
    if (disposition === "handled") {
      yield* settleHandledPiPrompt({ ...deps, session, turnId });
    } else if (session.awaitingAcceptanceTurnId === turnId) {
      session.awaitingAcceptanceAcknowledged = true;
      // Pi before 0.99 sends no disposition, and consumed input never gets a user message.
      if (disposition === undefined) {
        yield* settlePiRunIfIdle({ ...deps, session, aborted: false });
      }
    }
    return {
      threadId: input.threadId,
      turnId,
      resumeCursor: buildResumeCursor(session),
    } satisfies ProviderTurnStartResult;
  });

  const interruptTurn: PiAdapterShape["interruptTurn"] = Effect.fn("interruptTurn")(
    function* (threadId, _turnId) {
      const session = yield* requireSession(threadId);
      // An aborted run may never accept a steered prompt; let its end events settle the turn.
      clearPiAwaitingAcceptance(session);
      yield* Effect.tryPromise({
        try: () => session.process.write({ type: "abort" }),
        catch: (cause) =>
          new ProviderAdapterRequestError({
            provider: PROVIDER,
            method: "abort",
            detail: toMessage(cause, "Failed to interrupt Pi turn."),
            cause,
          }),
      });
      // An idle Pi has no run to abort and may send no end event.
      if (session.activeTurnId || session.agentRunning) {
        yield* settlePiRunIfIdle({ ...deps, session, aborted: true });
      }
    },
  );

  const steerTurn: NonNullable<PiAdapterShape["steerTurn"]> = Effect.fn("steerTurn")(
    function* (threadId, input, turnId) {
      const session = yield* requireSession(threadId);
      if (turnId !== undefined && session.activeTurnId !== turnId) {
        return yield* new ProviderAdapterValidationError({
          provider: PROVIDER,
          operation: "steerTurn",
          issue: "The requested turn is no longer active.",
        });
      }
      yield* Effect.tryPromise({
        try: () => session.process.request({ type: "steer", message: input }),
        catch: (cause) =>
          new ProviderAdapterRequestError({
            provider: PROVIDER,
            method: "steer",
            detail: toMessage(cause, "Failed to steer the Pi turn."),
            cause,
          }),
      });
    },
  );

  const respondToRequest: PiAdapterShape["respondToRequest"] = (_threadId, _requestId, _decision) =>
    Effect.fail(
      new ProviderAdapterValidationError({
        provider: PROVIDER,
        operation: "respondToRequest",
        issue:
          "Pi adapter does not expose approval requests separately in the current implementation.",
      }),
    );

  const respondToUserInput = makeRespondToUserInput({
    requireSession: requireSession as never,
    emit: deps.emit,
    makeSyntheticEvent: deps.makeSyntheticEvent,
  });

  const sessionControlMethods = makePiSessionControlMethods({
    emit: deps.emit,
    makeSyntheticEvent: deps.makeSyntheticEvent,
    sessions: deps.sessions,
    stopSessionRecord,
    requireSession,
  });

  return {
    startSession,
    sendTurn,
    interruptTurn,
    steerTurn,
    stopThreadSubagents: makePiStopThreadSubagents({ requireSession }),
    respondToRequest,
    respondToUserInput,
    ...sessionControlMethods,
  } satisfies Pick<
    PiAdapterShape,
    | "startSession"
    | "sendTurn"
    | "interruptTurn"
    | "steerTurn"
    | "stopThreadSubagents"
    | "respondToRequest"
    | "respondToUserInput"
    | "stopSession"
    | "listSessions"
    | "hasSession"
    | "readThread"
    | "rollbackThread"
    | "stopAll"
  >;
}
