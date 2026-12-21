/**
 * DevinAdapter types and internal helpers.
 *
 * @module DevinAdapter.types
 */
import * as nodePath from "node:path";

import {
  ApprovalRequestId,
  type DevinModelOptions,
  EventId,
  type ProviderInteractionMode,
  type ProviderSession,
  RuntimeRequestId,
  type RuntimeMode,
  type ThreadId,
  TurnId,
} from "@bigbud/contracts";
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
import { type AcpSessionModeState, parsePermissionRequest } from "../../acp/AcpRuntimeModel.ts";
import { makeAcpNativeLoggers } from "../../acp/AcpNativeLogging.ts";
import { type PendingApproval, type PendingUserInput } from "../../acp/acpPendingRequests.ts";
import {
  ACP_APPROVAL_MODE_ALIASES,
  ACP_IMPLEMENT_MODE_ALIASES,
  ACP_PLAN_MODE_ALIASES,
  findModeByAliases,
  isPlanMode,
} from "../../acp/acpSessionModes.ts";
import { applyDevinAcpModelSelection, makeDevinAcpRuntime } from "../../acp/DevinAcpSupport.ts";
import { DevinAdapter } from "../../Services/Devin/Adapter.ts";
import { resolveDevinAcpBaseModelId } from "./Provider.ts";
import { type EventNdjsonLogger, makeEventNdjsonLogger } from "../EventNdjsonLogger.ts";
import type { SessionFsOwnerWorkspace } from "../../../remote-workspace-bridge/remoteWorkspaceSessionFsBridge.owner.ts";
import type { RemoteAgentPtyResolver } from "../../../remote-agent/remoteAgentPtyAdapter.ts";
import type { RemoteWorkspaceReadinessProbe } from "../../../remote-workspace-bridge/remoteWorkspaceReadiness.ts";

export const PROVIDER = "devin" as const;
export const DEVIN_RESUME_VERSION = 1 as const;

export interface DevinAdapterLiveOptions {
  readonly nativeEventLogPath?: string;
  readonly nativeEventLogger?: EventNdjsonLogger;
  readonly remoteAgentPtyResolver?: RemoteAgentPtyResolver;
  readonly sessionFsOwner?: SessionFsOwnerWorkspace;
  readonly remoteWorkspaceReadinessProbe?: RemoteWorkspaceReadinessProbe;
}

export interface DevinSessionContext extends AcpTurnState {
  readonly threadId: ThreadId;
  readonly sessionEpoch: number;
  session: ProviderSession;
  readonly scope: Scope.Closeable;
  readonly acp: AcpSessionRuntimeShape;
  readonly orchestrationBridgeCleanup?: () => Promise<void>;
  notificationFiber: Fiber.Fiber<void, never> | undefined;
  readonly pendingApprovals: Map<ApprovalRequestId, PendingApproval>;
  readonly pendingUserInputs: Map<ApprovalRequestId, PendingUserInput>;
  readonly turns: Array<{ id: TurnId; items: Array<unknown> }>;
  lastPlanFingerprint: string | undefined;
  activeTurnId: TurnId | undefined;
  stopped: boolean;
}

export interface DevinEventStamp {
  readonly eventId: ReturnType<typeof EventId.make>;
  readonly createdAt: string;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseDevinResume(raw: unknown): { sessionId: string } | undefined {
  if (!isRecord(raw)) return undefined;
  if (raw.schemaVersion !== DEVIN_RESUME_VERSION) return undefined;
  if (typeof raw.sessionId !== "string" || !raw.sessionId.trim()) return undefined;
  return { sessionId: raw.sessionId.trim() };
}

export function resolveRequestedModeId(input: {
  readonly interactionMode: ProviderInteractionMode | undefined;
  readonly runtimeMode: RuntimeMode;
  readonly modeState: AcpSessionModeState | undefined;
}): string | undefined {
  const modeState = input.modeState;
  if (!modeState) {
    return undefined;
  }

  if (input.interactionMode === "plan") {
    return findModeByAliases(modeState.availableModes, ACP_PLAN_MODE_ALIASES)?.id;
  }

  if (input.runtimeMode === "approval-required") {
    return (
      findModeByAliases(modeState.availableModes, ACP_APPROVAL_MODE_ALIASES)?.id ??
      findModeByAliases(modeState.availableModes, ACP_IMPLEMENT_MODE_ALIASES)?.id ??
      modeState.availableModes.find((mode) => !isPlanMode(mode))?.id ??
      modeState.currentModeId
    );
  }

  return (
    findModeByAliases(modeState.availableModes, ACP_IMPLEMENT_MODE_ALIASES)?.id ??
    findModeByAliases(modeState.availableModes, ACP_APPROVAL_MODE_ALIASES)?.id ??
    modeState.availableModes.find((mode) => !isPlanMode(mode))?.id ??
    modeState.currentModeId
  );
}

export function applyRequestedSessionConfiguration<E>(input: {
  readonly runtime: AcpSessionRuntimeShape;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode | undefined;
  readonly modelSelection:
    | {
        readonly model: string;
        readonly options?: DevinModelOptions | null | undefined;
      }
    | undefined;
  readonly mapError: (context: {
    readonly cause: import("effect-acp/errors").AcpError;
    readonly method: "session/set_config_option" | "session/set_mode";
  }) => E;
}): Effect.Effect<void, E> {
  return Effect.gen(function* () {
    if (input.modelSelection) {
      yield* applyDevinAcpModelSelection({
        runtime: input.runtime,
        model: input.modelSelection.model,
        modelOptions: input.modelSelection.options,
        mapError: ({ cause }) =>
          input.mapError({
            cause,
            method: "session/set_config_option",
          }),
      });
    }

    const requestedModeId = resolveRequestedModeId({
      interactionMode: input.interactionMode,
      runtimeMode: input.runtimeMode,
      modeState: yield* input.runtime.getModeState,
    });
    if (!requestedModeId) {
      return;
    }

    yield* input.runtime.setMode(requestedModeId).pipe(
      Effect.mapError((cause) =>
        input.mapError({
          cause,
          method: "session/set_mode",
        }),
      ),
    );
  });
}

export type { PendingApproval, PendingUserInput } from "../../acp/acpPendingRequests.ts";
export {
  settlePendingApprovalsAsCancelled,
  settlePendingUserInputsAsEmptyAnswers,
} from "../../acp/acpPendingRequests.ts";
export { normalizeModeSearchText } from "../../acp/acpSessionModes.ts";
export { selectAutoApprovedPermissionOption } from "../../acp/acpPermissionOptions.ts";
export {
  ACP_APPROVAL_MODE_ALIASES,
  ACP_IMPLEMENT_MODE_ALIASES,
  ACP_PLAN_MODE_ALIASES,
  findModeByAliases,
  isPlanMode,
};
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
  applyDevinAcpModelSelection,
  makeDevinAcpRuntime,
  DevinAdapter,
  resolveDevinAcpBaseModelId,
  makeEventNdjsonLogger,
};
