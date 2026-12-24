import { refusePendingInteractions } from "../../pendingInteractionAdmission.ts";
/**
 * CopilotAdapter.session — session lifecycle operations.
 *
 * Contains `makeStartSession`, `makeSendTurn`, `makeInterruptTurn`,
 * `makeStopSessionRecord`, `makeStopSession`, `makeStopAll`,
 * `makeListSessions`, `makeHasSession`, `makeReadThread`, and
 * `makeRollbackThread` — extracted from the main adapter factory.
 *
 * @module CopilotAdapter.session
 */
import { randomUUID } from "node:crypto";

import { type ProviderSession, type ProviderTurnStartResult, TurnId } from "@bigbud/contracts";
import { type MessageOptions } from "@microsoft/copilot-sdk";
import { Effect } from "effect";

import {
  canReadManagedProviderPaths,
  prepareManagedAttachmentContext,
} from "../../../attachments/providerAttachments.managed.ts";
import { ProviderAdapterRequestError, ProviderAdapterValidationError } from "../../Errors.ts";
import { type CopilotAdapterShape } from "../../Services/Copilot/Adapter.ts";
import {
  PROVIDER,
  type ActiveCopilotSession,
  buildThreadSnapshot,
  isSessionNotFoundError,
  sendOnCopilotSession,
  toMessage,
  toSendTurnError,
} from "./Adapter.types.ts";
export { makeStartSession } from "./Adapter.session.start.ts";
export type { SessionOpsDeps } from "./Adapter.session.start.ts";
import { type SessionOpsDeps } from "./Adapter.session.start.ts";
import { applyCopilotTurnMode } from "./Adapter.session.mode.ts";

export const makeSendTurn =
  (deps: SessionOpsDeps): CopilotAdapterShape["sendTurn"] =>
  (input) =>
    Effect.gen(function* () {
      const record = yield* deps.requireSession(input.threadId);
      const initialRefusal = refusePendingInteractions({
        provider: PROVIDER,
        sessionEpoch: record.sessionEpoch,
        approvals: record.pendingApprovals,
        userInputs: record.pendingUserInputs,
      });
      if (initialRefusal) return yield* initialRefusal;
      if (record.activeTurnId) {
        // Same busy refusal as other adapters; the orchestrator re-queues the message.
        return yield* new ProviderAdapterValidationError({
          provider: PROVIDER,
          operation: "sendTurn",
          issue: `Turn '${record.activeTurnId}' is already active. Interrupt or wait for it to complete before starting another turn.`,
        });
      }
      const prepared = yield* Effect.tryPromise({
        try: () =>
          prepareManagedAttachmentContext(
            input.input ?? "",
            input.attachments ?? [],
            deps.serverConfig.attachmentsDir,
            canReadManagedProviderPaths(record),
          ),
        catch: (cause) =>
          new ProviderAdapterRequestError({
            provider: PROVIDER,
            method: "session.send",
            detail: toMessage(cause, "Failed to prepare attachments."),
            cause,
          }),
      });
      const attachments: MessageOptions["attachments"] = prepared.attachments
        .filter(
          ({ attachment }) =>
            attachment.mimeType.startsWith("image/") || attachment.mimeType === "application/pdf",
        )
        .map(({ attachment, bytes }) => ({
          type: "blob",
          data: bytes.toString("base64"),
          mimeType: attachment.mimeType,
          displayName: attachment.name,
        }));

      const copilotModelSelection =
        input.modelSelection?.provider === "copilot" ? input.modelSelection : undefined;

      if (copilotModelSelection) {
        record.model = copilotModelSelection.model;

        yield* Effect.tryPromise({
          try: async () => {
            try {
              await record.session.setModel(
                copilotModelSelection.model,
                copilotModelSelection.options?.reasoningEffort
                  ? { reasoningEffort: copilotModelSelection.options.reasoningEffort }
                  : undefined,
              );
            } catch (firstError) {
              if (isSessionNotFoundError(firstError)) {
                const freshSession = await record.renewSession();
                record.session = freshSession;
                record.appliedMode = undefined;
                await record.session.setModel(
                  copilotModelSelection.model,
                  copilotModelSelection.options?.reasoningEffort
                    ? { reasoningEffort: copilotModelSelection.options.reasoningEffort }
                    : undefined,
                );
              } else {
                throw firstError;
              }
            }
          },
          catch: (cause) =>
            new ProviderAdapterRequestError({
              provider: PROVIDER,
              method: "session.setModel",
              detail: toMessage(cause, "Failed to apply GitHub Copilot model selection."),
              cause,
            }),
        });
      }

      yield* applyCopilotTurnMode(record, input);

      const refusal = refusePendingInteractions({
        provider: PROVIDER,
        sessionEpoch: record.sessionEpoch,
        approvals: record.pendingApprovals,
        userInputs: record.pendingUserInputs,
      });
      if (refusal) return yield* refusal;
      const turnId = TurnId.make(`copilot-turn-${randomUUID()}`);
      record.activeTurnId = turnId;
      record.planTrackingToolCallIds.clear();
      record.lastPlanFingerprint = undefined;
      record.updatedAt = new Date().toISOString();

      // A new turn waits behind any in-flight work; `immediate` is reserved for steering.
      const sendPayload: Parameters<typeof record.session.send>[0] = {
        prompt: prepared.text,
        ...(attachments.length > 0 ? { attachments } : {}),
        mode: "enqueue",
      };

      yield* Effect.tryPromise({
        try: () => sendOnCopilotSession(record, sendPayload),
        catch: toSendTurnError,
      }).pipe(
        Effect.tapError(() =>
          Effect.sync(() => {
            // A failed send never started this turn; keep the session usable.
            if (record.activeTurnId === turnId) record.activeTurnId = undefined;
          }),
        ),
      );

      return {
        threadId: input.threadId,
        turnId,
        resumeCursor: { sessionId: record.session.sessionId },
      } satisfies ProviderTurnStartResult;
    });

/**
 * SDK v2 `session.abort` rejects with the runtime's JSON-RPC error. A failed abort while the turn is
 * still active then follows the best-effort stop path, so the turn cannot keep running; the session
 * exits recoverably and the next turn starts a new one from the saved resume cursor. If the turn
 * already finished (Stop pressed as it completed), the session stays as it is.
 */
export const makeInterruptTurn =
  (deps: SessionOpsDeps): CopilotAdapterShape["interruptTurn"] =>
  (threadId) =>
    Effect.gen(function* () {
      const record = yield* deps.requireSession(threadId);
      const abortError = yield* Effect.tryPromise({
        try: () => record.session.abort(),
        catch: (cause) =>
          new ProviderAdapterRequestError({
            provider: PROVIDER,
            method: "session.abort",
            detail: toMessage(cause, "Failed to interrupt GitHub Copilot turn."),
            cause,
          }),
      }).pipe(
        Effect.as(undefined),
        Effect.catch((error) => Effect.succeed(error)),
      );
      if (!abortError || !record.activeTurnId) return;
      const exited = yield* deps.makeSyntheticEvent(threadId, "session.exited", {
        reason: "GitHub Copilot could not interrupt the turn, so its session was stopped.",
        recoverable: true,
        exitKind: "error",
      });
      // Teardown is best-effort; the record goes and the exit is emitted even if a step fails.
      yield* Effect.ignore(stopSessionRecord(record));
      if (deps.sessions.get(threadId) === record) deps.sessions.delete(threadId);
      yield* deps.emit([exited]);
    });

/** Longer than a graceful SDK stop on a healthy runtime; a hung stop falls back to `forceStop`. */
const CLIENT_STOP_TIMEOUT_MS = 15_000;

/** Graceful, bounded client stop. A throw, reported cleanup errors or a hang force-stop it. */
async function stopCopilotClient(client: ActiveCopilotSession["client"]): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), CLIENT_STOP_TIMEOUT_MS);
  });
  try {
    const outcome = await Promise.race([client.stop(), timedOut]);
    if (outcome !== "timeout" && outcome.length === 0) return;
  } catch {
    // Falls through to forceStop, which kills the process and releases the runtime lease.
  } finally {
    clearTimeout(timer);
  }
  await client.forceStop();
}

/**
 * Disconnect and clean up a single session record. Each step runs even if an earlier one fails,
 * so a dead connection cannot leak the runtime process; the first failure is still reported.
 */
export const stopSessionRecord = (
  record: ActiveCopilotSession,
): Effect.Effect<void, ProviderAdapterRequestError> =>
  Effect.tryPromise({
    try: async () => {
      const failures: unknown[] = [];
      const attempt = async (step: () => unknown) => {
        try {
          await step();
        } catch (cause) {
          failures.push(cause);
        }
      };
      record.stopped = true;
      await attempt(() => record.unsubscribe());
      for (const pending of record.pendingApprovals.values()) {
        pending.resolve({ kind: "reject" });
      }
      for (const pending of record.pendingUserInputs.values()) {
        pending.resolve({ answer: "", wasFreeform: true });
      }
      record.pendingApprovals.clear();
      record.pendingUserInputs.clear();
      await attempt(() => record.session.disconnect());
      await attempt(() => stopCopilotClient(record.client));
      await attempt(() => record.cleanupRemoteWorkspaceBridge?.());
      if (failures.length > 0) throw failures[0];
    },
    catch: (cause) =>
      new ProviderAdapterRequestError({
        provider: PROVIDER,
        method: "session.stop",
        detail: toMessage(cause, "Failed to stop GitHub Copilot session."),
        cause,
      }),
  });

export const makeStopSession =
  (deps: SessionOpsDeps): CopilotAdapterShape["stopSession"] =>
  (threadId) =>
    Effect.gen(function* () {
      const record = yield* deps.requireSession(threadId);
      yield* stopSessionRecord(record);
    });

export const makeListSessions =
  (deps: SessionOpsDeps): CopilotAdapterShape["listSessions"] =>
  () =>
    Effect.succeed(
      Array.from(deps.sessions.values()).map((record) => {
        return Object.assign(
          {
            provider: PROVIDER,
            status: record.activeTurnId ? ("running" as const) : ("ready" as const),
            runtimeMode: record.runtimeMode,
            threadId: record.threadId,
            sessionEpoch: record.sessionEpoch,
            ...(record.providerRuntimeExecutionTargetId
              ? { providerRuntimeExecutionTargetId: record.providerRuntimeExecutionTargetId }
              : {}),
            ...(record.workspaceExecutionTargetId
              ? { workspaceExecutionTargetId: record.workspaceExecutionTargetId }
              : {}),
            resumeCursor: { sessionId: record.session.sessionId },
            createdAt: record.createdAt,
            updatedAt: record.updatedAt,
          },
          record.cwd ? { cwd: record.cwd } : undefined,
          record.model ? { model: record.model } : undefined,
          record.activeTurnId ? { activeTurnId: record.activeTurnId } : undefined,
          record.lastError ? { lastError: record.lastError } : undefined,
        ) satisfies ProviderSession;
      }),
    );

export const makeHasSession =
  (deps: SessionOpsDeps): CopilotAdapterShape["hasSession"] =>
  (threadId) =>
    Effect.succeed(deps.sessions.has(threadId));

export const makeReadThread =
  (deps: SessionOpsDeps): CopilotAdapterShape["readThread"] =>
  (threadId) =>
    Effect.gen(function* () {
      const record = yield* deps.requireSession(threadId);
      return buildThreadSnapshot(threadId, record.turns);
    });

export const makeRollbackThread =
  (): CopilotAdapterShape["rollbackThread"] => (threadId, _numTurns) =>
    Effect.fail(
      new ProviderAdapterValidationError({
        provider: PROVIDER,
        operation: "rollbackThread",
        issue: "GitHub Copilot sessions do not support rolling back conversation state.",
      }),
    ).pipe(Effect.annotateLogs({ threadId }));

export const makeStopAll =
  (deps: SessionOpsDeps): CopilotAdapterShape["stopAll"] =>
  () =>
    Effect.forEach(Array.from(deps.sessions.values()), stopSessionRecord, {
      concurrency: "unbounded",
    }).pipe(Effect.asVoid);
