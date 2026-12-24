import { recoverPendingMode } from "./ProviderCommandReactorHandlers.providerModes.ts";
import { isScopedPeerRequest } from "../../workspace-access/WorkspaceTaskIntent.ts";
import { workspaceReferenceRefusal } from "../../workspace-access/WorkspaceProviderPolicy.ts";
import { publishPeerObservation } from "./ProviderCommandReactorSessionOps.userTurn.ts";
import { ClaudeDestinationRuntime } from "../../provider/Layers/Claude/Adapter.destination.ts";
import { CopilotDestinationRuntime } from "../../provider/Layers/Copilot/Adapter.destination.ts";
import { PiDestinationRuntime } from "../../provider/Layers/Pi/Adapter.destination.ts";
import { isolatedStart } from "../../workspace-access/WorkspaceTurnRuntime.ts";
import { CodexDestinationRuntime } from "../../provider/Layers/Codex/Adapter.destination.ts";
import { Effect } from "effect";
import { providerAttachmentIssue } from "@bigbud/shared/providerAttachments";
import {
  isReadOnlyProviderThread,
  getProviderReadOnlyMessage,
  getReadOnlyThreadProvider,
} from "@bigbud/shared/providerLifecycle";

import { ProviderValidationError } from "../../provider/Errors.ts";
import { resolveTurnExecutionSettings } from "./ProviderCommandReactorSessionOps.settings.ts";
import type {
  SendTurnForThreadInput,
  SessionOpServices,
} from "./ProviderCommandReactorSessionOps.types.ts";

import { sendTurnAttempt } from "./ProviderCommandReactorSessionOps.send.ts";
import {
  type TurnStartRecoveryAttempt,
  withTurnStartRecovery,
} from "./ProviderCommandReactorSessionOps.recovery.turnStart.ts";
import type { ensureSessionForThread } from "./ProviderCommandReactorSessionOps.ts";
export const makeSendTurnForThread =
  (ensure: typeof ensureSessionForThread) => (services: SessionOpServices) =>
    Effect.fn("sendTurnForThread")(function* (input: SendTurnForThreadInput) {
      const thread = yield* services.resolveThread(input.threadId);
      if (!thread) return;
      if (isReadOnlyProviderThread(thread)) {
        return yield* new ProviderValidationError({
          operation: "ProviderCommandReactor.sendTurnForThread",
          issue: getProviderReadOnlyMessage(getReadOnlyThreadProvider(thread)),
        });
      }
      const effectiveInput = { ...input, ...resolveTurnExecutionSettings(thread, input) };
      const attachmentIssue =
        providerAttachmentIssue(
          thread.session?.providerName ?? effectiveInput.modelSelection.provider,
          input.attachments,
        ) ?? providerAttachmentIssue(effectiveInput.modelSelection.provider, input.attachments);
      if (attachmentIssue)
        return yield* new ProviderValidationError({
          operation: "ProviderCommandReactor.sendTurnForThread",
          issue: attachmentIssue,
        });
      const isolated = yield* isolatedStart(
        thread,
        effectiveInput.modelSelection.provider,
        effectiveInput.runtimeMode,
        services.workspaceCoordinator,
      );
      if (!isolated && isScopedPeerRequest(input.messageText))
        return yield* new ProviderValidationError({
          operation: "ProviderCommandReactor.sendTurnForThread",
          issue:
            "A paired file inspection requires an isolated coordinator. No ordinary worker or provider was started.",
        });
      if (!isolated) {
        const fallback = services.workspaceFallback
          ? yield* services.workspaceFallback.run({
              thread,
              provider: effectiveInput.modelSelection.provider,
              requestMessageId: input.requestMessageId,
              attachments: input.attachments,
            })
          : null;
        if (fallback) {
          // The started threads still report back through their watches.
          if (!(yield* publishPeerObservation(services, input, fallback.notice)))
            yield* Effect.logWarning("workspace fallback notice not published; turn changed", {
              threadId: input.threadId,
            });
          return;
        }
        for (const attachment of input.attachments ?? []) {
          if (attachment.type === "path" && attachment.workspace)
            return yield* new ProviderValidationError({
              operation: "ProviderCommandReactor.sendTurnForThread",
              issue: workspaceReferenceRefusal(
                effectiveInput.modelSelection.provider,
                attachment.workspace.hostLabel,
                attachment.name,
              ),
            });
        }
      }
      if (thread.pendingSelection) {
        const confirmed = yield* recoverPendingMode(
          services,
          thread,
          input.createdAt,
          ensure(services),
        );
        if (!confirmed) return;
        if (
          input.runtimeMode === thread.runtimeMode &&
          input.interactionMode === thread.interactionMode
        ) {
          effectiveInput.runtimeMode = confirmed.runtimeMode;
          effectiveInput.interactionMode = confirmed.interactionMode;
          effectiveInput.providerModeSelection = confirmed.providerModeSelection ?? undefined;
        }
      }
      // Maintenance stopped this session for a tool update: resume it once instead of replaying.
      const provider = effectiveInput.modelSelection.provider;
      const stopped = isolated ? undefined : services.toolUpdates?.stoppedSession(input.threadId);
      let resume: TurnStartRecoveryAttempt | undefined =
        stopped?.provider === provider
          ? { mode: "revive", resumeCursor: stopped.resumeCursor }
          : undefined;
      yield* withTurnStartRecovery({
        isolated: isolated !== null,
        threadId: input.threadId,
        provider,
        providerService: services.providerService,
        orchestrationEngine: services.orchestrationEngine,
        states: services.capabilityContextStates,
        attempt: (retry, dispatch) => {
          const recovery = retry ?? resume;
          resume = undefined;
          return sendTurnAttempt(
            services,
            ensure(services),
          )({
            ...effectiveInput,
            ...(recovery ? { recovery } : {}),
            dispatch,
            isolated: isolated !== null,
          });
        },
      }).pipe(
        Effect.tap(() => services.toolUpdates?.forgetStopped(input.threadId) ?? Effect.void),
        Effect.provideService(
          CodexDestinationRuntime,
          isolated && !("provider" in isolated) ? isolated : null,
        ),
        Effect.provideService(
          ClaudeDestinationRuntime,
          isolated && "provider" in isolated && isolated.provider === "claudeAgent"
            ? isolated
            : null,
        ),
        Effect.provideService(
          CopilotDestinationRuntime,
          isolated && "provider" in isolated && isolated.provider === "copilot" ? isolated : null,
        ),
        Effect.provideService(
          PiDestinationRuntime,
          isolated && "provider" in isolated && isolated.provider === "pi" ? isolated : null,
        ),
      );
    });
