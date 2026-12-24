import {
  ThreadId,
  TurnId,
  type ProviderRuntimeEvent,
  type ProviderSendTurnInput,
  type ProviderSession,
  type UserInputQuestion,
} from "@bigbud/contracts";
import type { CreateSessionOptions, SessionOptionsBase } from "@microsoft/copilot-sdk";
import { FULL_ACCESS_AUTO_APPROVE_AFTER_MS } from "@bigbud/shared/approvals";
import { Effect } from "effect";

import { BIGBUD_PLAN_TRACKING_TOOL_INSTRUCTION } from "../../../orchestration-tools/threadPlanTrackingTool.shared.ts";
import type { PendingApprovalRequest, PendingUserInputRequest } from "./Adapter.types.ts";
import {
  USER_INPUT_QUESTION_ID,
  copilotHostMayAutoApprove,
  getCopilotSessionApprovalMetadata,
  isCopilotModelSelection,
  requestDetailFromPermissionRequest,
  requestTypeFromPermissionRequest,
} from "./Adapter.types.ts";

/** Option groups layered onto the base session (remote workspace bridge, orchestration tools). */
export type CopilotSessionOverrides = Pick<
  CreateSessionOptions,
  "systemMessage" | "tools" | "mcp" | "state"
>;

/**
 * Options valid for both `createSession` and `resumeSession`. SDK v2 does not carry callbacks over
 * to a resumed handle, so resume and renew always receive this complete set again.
 */
export type CopilotSessionOptions = Omit<SessionOptionsBase, "filesystem" | "instructions">;

export function buildSessionConfig(input: {
  readonly threadId: ThreadId;
  readonly runtimeMode: ProviderSession["runtimeMode"];
  readonly cwd?: string;
  readonly modelSelection?:
    | ProviderSendTurnInput["modelSelection"]
    | ProviderSession["resumeCursor"];
  readonly sessionConfigOverrides?: CopilotSessionOverrides;
  readonly pendingApprovals: Map<string, PendingApprovalRequest>;
  readonly pendingUserInputs: Map<string, PendingUserInputRequest>;
  readonly activeTurnId: () => TurnId | undefined;
  readonly stoppedRef: { stopped: boolean };
  readonly emit: (events: ReadonlyArray<ProviderRuntimeEvent>) => Effect.Effect<void>;
  // biome-ignore lint/suspicious/noExplicitAny: mirrors existing session deps typing
  readonly makeSyntheticEvent: (
    threadId: ThreadId,
    type: string,
    payload: any,
    extra?: { turnId?: TurnId; itemId?: string; requestId?: string },
  ) => Effect.Effect<ProviderRuntimeEvent>;
}): CopilotSessionOptions {
  const overrides = input.sessionConfigOverrides;
  const systemMessage = overrides?.systemMessage;
  const reasoningEffort = isCopilotModelSelection(input.modelSelection)
    ? input.modelSelection.options?.reasoningEffort
    : undefined;

  return {
    ...(isCopilotModelSelection(input.modelSelection) ? { model: input.modelSelection.model } : {}),
    ...(reasoningEffort ? { inference: { reasoningEffort } } : {}),
    ...(input.cwd ? { workingDirectory: input.cwd } : {}),
    events: { streaming: true },
    systemMessage: {
      mode: "append",
      content:
        "You have access to a Chromium browser in this environment. " +
        "Use it when the task requires live web interaction, navigation, UI verification, login flows, repros, scraping, or screenshots. " +
        "Prefer codebase inspection first when the task is local-only. " +
        `${BIGBUD_PLAN_TRACKING_TOOL_INSTRUCTION} ` +
        "Summarize what was verified, including URL and important observations. " +
        "Avoid unnecessary browser use when terminal or file tools are sufficient." +
        (systemMessage?.content ? ` ${systemMessage.content}` : ""),
    },
    ...(overrides?.tools ? { tools: overrides.tools } : {}),
    ...(overrides?.mcp ? { mcp: overrides.mcp } : {}),
    // Infinite sessions stay on: the effective default under SDK 1.0.28 (Phase 0 step 4).
    state: { ...overrides?.state, infiniteSessions: { enabled: true } },
    permissions: {
      onRequest: (request, invocation) => {
        const autoApprove =
          input.runtimeMode === "full-access" && copilotHostMayAutoApprove(request, invocation);
        return new Promise((resolve) => {
          const requestId = crypto.randomUUID();
          const currentTurnId = input.activeTurnId();
          const requestType = requestTypeFromPermissionRequest(request);
          const requestDetail = requestDetailFromPermissionRequest(request);
          const sessionApproval = getCopilotSessionApprovalMetadata(request);
          input.pendingApprovals.set(requestId, {
            request,
            requestType,
            turnId: currentTurnId,
            resolve,
          });

          void input
            .makeSyntheticEvent(
              input.threadId,
              "request.opened",
              {
                requestType,
                ...(requestDetail ? { detail: requestDetail } : {}),
                args: request,
                sessionApprovalAvailable: sessionApproval.available,
                ...(sessionApproval.label ? { sessionApprovalLabel: sessionApproval.label } : {}),
                ...(autoApprove ? { autoApproveAfterMs: FULL_ACCESS_AUTO_APPROVE_AFTER_MS } : {}),
              },
              {
                ...(currentTurnId ? { turnId: currentTurnId } : {}),
                requestId,
              },
            )
            .pipe(
              Effect.flatMap((event) => input.emit([event])),
              Effect.runPromise,
            )
            .catch(() => undefined);

          if (autoApprove) {
            void Effect.gen(function* () {
              yield* Effect.sleep(FULL_ACCESS_AUTO_APPROVE_AFTER_MS);
              if (input.stoppedRef.stopped) {
                return;
              }
              const pending = input.pendingApprovals.get(requestId);
              if (!pending) {
                return;
              }

              input.pendingApprovals.delete(requestId);
              pending.resolve({ kind: "approve-once" });

              const event = yield* input.makeSyntheticEvent(
                input.threadId,
                "request.resolved",
                {
                  requestType,
                  decision: "accept",
                },
                {
                  ...(currentTurnId ? { turnId: currentTurnId } : {}),
                  requestId,
                },
              );
              yield* input.emit([{ ...event, requestGeneration: requestId }]);
            })
              .pipe(Effect.runPromise)
              .catch(() => undefined);
          }
        });
      },
    },
    interaction: {
      onUserInputRequest: (request, _invocation) =>
        new Promise((resolve) => {
          const requestId = crypto.randomUUID();
          const currentTurnId = input.activeTurnId();
          input.pendingUserInputs.set(requestId, {
            turnId: currentTurnId,
            choices: request.choices ?? [],
            resolve,
          });

          const question: UserInputQuestion = {
            id: USER_INPUT_QUESTION_ID,
            header: "Question",
            question: request.question,
            options: (request.choices ?? []).map((choice: string) => ({
              label: choice,
              description: choice,
            })),
          };

          void input
            .makeSyntheticEvent(
              input.threadId,
              "user-input.requested",
              { questions: [question] },
              {
                ...(currentTurnId ? { turnId: currentTurnId } : {}),
                requestId,
              },
            )
            .pipe(
              Effect.flatMap((event) => input.emit([event])),
              Effect.runPromise,
            )
            .catch(() => undefined);
        }),
    },
  };
}
