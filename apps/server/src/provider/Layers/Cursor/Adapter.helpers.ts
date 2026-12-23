/**
 * CursorAdapter types and internal helpers.
 *
 * @module CursorAdapter.types
 */
import * as nodePath from "node:path";

import { FULL_ACCESS_AUTO_APPROVE_AFTER_MS } from "@bigbud/shared/approvals";
import {
  ApprovalRequestId,
  type CursorModelOptions,
  EventId,
  type ProviderApprovalDecision,
  type ProviderInteractionMode,
  type ProviderSession,
  type ProviderUserInputAnswers,
  RuntimeRequestId,
  type RuntimeMode,
  type ThreadId,
  TurnId,
} from "@bigbud/contracts";
import type { ProviderModeSelection } from "@bigbud/contracts/orchestration/orchestration.providerModes.ts";
import {
  DateTime,
  Deferred,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Option,
  PubSub,
  Random,
  Scope,
  Semaphore,
  Stream,
  SynchronizedRef,
} from "effect";
import { ChildProcessSpawner } from "effect/process";
import type * as EffectAcpSchema from "effect-acp/schema";

import { resolveAttachmentPath } from "../../../attachments/attachmentStore.ts";
import { ServerConfig } from "../../../startup/config.ts";
import { ServerSettingsService } from "../../../ws/serverSettings.ts";
import {
  ProviderAdapterProcessError,
  ProviderAdapterRequestError,
  ProviderAdapterSessionNotFoundError,
  ProviderAdapterValidationError,
} from "../../Errors.ts";
import { acpPermissionOutcome, mapAcpToAdapterError } from "../../acp/AcpAdapterSupport.ts";
import { type AcpSessionRuntimeShape } from "../../acp/AcpSessionRuntime.ts";
import type { AcpTurnState } from "../../acp/AcpTurnSettlement.ts";
import {
  makeAcpAssistantItemEvent,
  makeAcpContentDeltaEvent,
  makeAcpPlanUpdatedEvent,
  makeAcpRequestOpenedEvent,
  makeAcpRequestResolvedEvent,
  makeAcpToolCallEvent,
} from "../../acp/AcpCoreRuntimeEvents.ts";
import { parsePermissionRequest } from "../../acp/AcpRuntimeModel.ts";
import { applyAcpSessionMode } from "../../acp/acpNativeModes.ts";
import { makeAcpNativeLoggers } from "../../acp/AcpNativeLogging.ts";
import { applyCursorAcpModelSelection, makeCursorAcpRuntime } from "../../acp/CursorAcpSupport.ts";
import {
  CursorAskQuestionRequest,
  CursorCreatePlanRequest,
  CursorUpdateTodosRequest,
  extractAskQuestions,
  extractPlanMarkdown,
  extractTodosAsPlan,
} from "../../acp/CursorAcpExtension.ts";
import { CursorAdapter } from "../../Services/Cursor/Adapter.ts";
import type { SessionFsOwnerWorkspace } from "../../../remote-workspace-bridge/remoteWorkspaceSessionFsBridge.owner.ts";
import type { RemoteAgentPtyResolver } from "../../../remote-agent/remoteAgentPtyAdapter.ts";
import type { RemoteWorkspaceReadinessProbe } from "../../../remote-workspace-bridge/remoteWorkspaceReadiness.ts";
import type { CursorHost } from "./Provider.host.ts";
import { resolveCursorAcpBaseModelId } from "./Provider.ts";
import { type EventNdjsonLogger, makeEventNdjsonLogger } from "../EventNdjsonLogger.ts";

export const PROVIDER = "cursor" as const;
export const CURSOR_RESUME_VERSION = 1 as const;

export interface CursorAdapterLiveOptions {
  readonly nativeEventLogPath?: string;
  readonly nativeEventLogger?: EventNdjsonLogger;
  readonly remoteAgentPtyResolver?: RemoteAgentPtyResolver;
  readonly sessionFsOwner?: SessionFsOwnerWorkspace;
  readonly remoteWorkspaceReadinessProbe?: RemoteWorkspaceReadinessProbe;
}

export interface PendingApproval {
  readonly decision: Deferred.Deferred<ProviderApprovalDecision>;
  readonly kind: string | "unknown";
}

export interface PendingUserInput {
  readonly resolution: Deferred.Deferred<CursorUserInputResolution>;
}

export type CursorUserInputResolution =
  | { readonly outcome: "answered"; readonly answers: ProviderUserInputAnswers }
  | { readonly outcome: "cancelled" };

export interface CursorSessionContext extends AcpTurnState {
  readonly threadId: ThreadId;
  readonly sessionEpoch: number;
  session: ProviderSession;
  autoApprove?: boolean;
  readonly scope: Scope.Closeable;
  readonly acp: AcpSessionRuntimeShape;
  /** CLI family; Grok Build keeps its current model when the requested one is unlisted. */
  readonly host?: CursorHost;
  readonly orchestrationBridgeCleanup?: () => Promise<void>;
  notificationFiber: Fiber.Fiber<void, never> | undefined;
  readonly pendingApprovals: Map<ApprovalRequestId, PendingApproval>;
  readonly pendingUserInputs: Map<ApprovalRequestId, PendingUserInput>;
  readonly turns: Array<{ id: TurnId; items: Array<unknown> }>;
  lastPlanFingerprint: string | undefined;
  activeTurnId: TurnId | undefined;
  stopped: boolean;
}

export interface CursorEventStamp {
  readonly eventId: ReturnType<typeof EventId.make>;
  readonly createdAt: string;
}

export function settlePendingApprovalsAsCancelled(
  pendingApprovals: ReadonlyMap<ApprovalRequestId, PendingApproval>,
): Effect.Effect<void> {
  const pendingEntries = Array.from(pendingApprovals.values());
  return Effect.forEach(
    pendingEntries,
    (pending) => Deferred.succeed(pending.decision, "cancel").pipe(Effect.ignore),
    { discard: true },
  );
}

export function settlePendingUserInputsAsCancelled(
  pendingUserInputs: ReadonlyMap<ApprovalRequestId, PendingUserInput>,
): Effect.Effect<void> {
  const pendingEntries = Array.from(pendingUserInputs.values());
  return Effect.forEach(
    pendingEntries,
    (pending) => Deferred.succeed(pending.resolution, { outcome: "cancelled" }).pipe(Effect.ignore),
    { discard: true },
  );
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseCursorResume(raw: unknown): { sessionId: string } | undefined {
  if (!isRecord(raw)) return undefined;
  if (raw.schemaVersion !== CURSOR_RESUME_VERSION) return undefined;
  if (typeof raw.sessionId !== "string" || !raw.sessionId.trim()) return undefined;
  return { sessionId: raw.sessionId.trim() };
}

export function applyRequestedSessionConfiguration<E>(input: {
  readonly runtime: AcpSessionRuntimeShape;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode | undefined;
  /** The thread's native selection; its Mode option wins over the legacy alias mapping. */
  readonly providerModeSelection?: ProviderModeSelection | undefined;
  readonly host?: CursorHost | undefined;
  readonly modelSelection:
    | {
        readonly model: string;
        readonly options?: CursorModelOptions | null | undefined;
      }
    | undefined;
  readonly mapError: (context: {
    readonly cause: import("effect-acp/errors").AcpError;
    readonly method: "session/set_config_option" | "session/set_mode";
  }) => E;
}): Effect.Effect<void, E> {
  return Effect.gen(function* () {
    if (input.modelSelection) {
      yield* applyCursorAcpModelSelection({
        runtime: input.runtime,
        model: input.modelSelection.model,
        modelOptions: input.modelSelection.options,
        ...(input.host ? { host: input.host } : {}),
        mapError: ({ cause }) =>
          input.mapError({
            cause,
            method: "session/set_config_option",
          }),
      });
    }

    yield* applyAcpSessionMode({
      runtime: input.runtime,
      runtimeMode: input.runtimeMode,
      interactionMode: input.interactionMode,
      providerModeSelection: input.providerModeSelection,
      mapError: (cause) => input.mapError({ cause, method: "session/set_mode" }),
    });
  });
}

export function selectAutoApprovedPermissionOption(
  request: EffectAcpSchema.RequestPermissionRequest,
): string | undefined {
  const allowAlwaysOption = request.options.find((option) => option.kind === "allow_always");
  if (typeof allowAlwaysOption?.optionId === "string" && allowAlwaysOption.optionId.trim()) {
    return allowAlwaysOption.optionId.trim();
  }

  const allowOnceOption = request.options.find((option) => option.kind === "allow_once");
  if (typeof allowOnceOption?.optionId === "string" && allowOnceOption.optionId.trim()) {
    return allowOnceOption.optionId.trim();
  }

  return undefined;
}

export function scheduleFullAccessPermissionAutoApproval(input: {
  readonly requestId: ApprovalRequestId;
  readonly pendingApprovals: Map<ApprovalRequestId, PendingApproval>;
  readonly stopped: () => boolean;
  readonly decision: Deferred.Deferred<ProviderApprovalDecision>;
}): void {
  void Effect.gen(function* () {
    yield* Effect.sleep(FULL_ACCESS_AUTO_APPROVE_AFTER_MS);
    if (input.stopped() || !input.pendingApprovals.has(input.requestId)) {
      return;
    }
    yield* Deferred.succeed(input.decision, "acceptForSession");
  })
    .pipe(Effect.runPromise)
    .catch(() => undefined);
}

// Re-export everything needed by CursorAdapter.ts
export {
  nodePath,
  ApprovalRequestId,
  EventId,
  RuntimeRequestId,
  TurnId,
  DateTime,
  Deferred,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Option,
  PubSub,
  Random,
  Scope,
  Semaphore,
  Stream,
  SynchronizedRef,
  ChildProcessSpawner,
  resolveAttachmentPath,
  ServerConfig,
  ServerSettingsService,
  ProviderAdapterProcessError,
  ProviderAdapterRequestError,
  ProviderAdapterSessionNotFoundError,
  ProviderAdapterValidationError,
  acpPermissionOutcome,
  mapAcpToAdapterError,
  makeAcpAssistantItemEvent,
  makeAcpContentDeltaEvent,
  makeAcpPlanUpdatedEvent,
  makeAcpRequestOpenedEvent,
  makeAcpRequestResolvedEvent,
  makeAcpToolCallEvent,
  parsePermissionRequest,
  makeAcpNativeLoggers,
  applyCursorAcpModelSelection,
  makeCursorAcpRuntime,
  CursorAskQuestionRequest,
  CursorCreatePlanRequest,
  CursorUpdateTodosRequest,
  extractAskQuestions,
  extractPlanMarkdown,
  extractTodosAsPlan,
  CursorAdapter,
  resolveCursorAcpBaseModelId,
  makeEventNdjsonLogger,
};
