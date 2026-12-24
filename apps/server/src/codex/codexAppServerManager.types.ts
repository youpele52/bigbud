import type { CodexAppServerProcess } from "./codexAppServerManager.processHandle.ts";
import readline from "node:readline";

import {
  ApprovalRequestId,
  ProviderItemId,
  ProviderInteractionMode,
  ProviderRequestKind,
  type ProviderSession,
  type ProviderUserInputAnswers,
  RuntimeMode,
  ThreadId,
  TurnId,
} from "@bigbud/contracts";

import { type CodexAccountSnapshot } from "../provider/codexAccount";
import type {
  CodexEffectiveModelSelection,
  CodexModelCatalog,
} from "./codexAppServerManager.modelSelection";
import type { CodexMcpReadinessTracker } from "./codexAppServerManager.mcpReadiness.ts";

export type PendingRequestKey = string;

/** Admission is rechecked at actual stdin dispatch, after any preceding backpressure. */
export interface CodexWriteOptions {
  readonly shouldDispatch: () => boolean;
  readonly onDispatch: () => void;
}

export interface PendingRequest {
  method: string;
  dispatched?: boolean;
  timeout: ReturnType<typeof setTimeout>;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

export interface PendingApprovalRequest {
  requestId: ApprovalRequestId;
  jsonRpcId: string | number;
  nativeThreadId?: string | undefined;
  nativeTurnId?: TurnId | undefined;
  epoch?: number | undefined;
  state?: "pending" | "response-sent-unconfirmed";
  uiClosed?: boolean;
  responding?: boolean;
  method:
    | "item/commandExecution/requestApproval"
    | "item/fileChange/requestApproval"
    | "item/fileRead/requestApproval";
  requestKind: ProviderRequestKind;
  threadId: ThreadId;
  turnId?: TurnId;
  itemId?: ProviderItemId;
}

export interface PendingUserInputRequest {
  requestId: ApprovalRequestId;
  jsonRpcId: string | number;
  nativeThreadId?: string | undefined;
  nativeTurnId?: TurnId | undefined;
  epoch?: number | undefined;
  state?: "pending" | "response-sent-unconfirmed";
  uiClosed?: boolean;
  responding?: boolean;
  threadId: ThreadId;
  turnId?: TurnId;
  itemId?: ProviderItemId;
}

export interface CodexDynamicToolSpec {
  readonly namespace?: string;
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly deferLoading?: boolean;
}

export interface CodexDynamicToolCallInput {
  readonly destinationAdmission?: import("./codexAppServerManager.destination.ts").CodexDestinationAdmission;
  readonly turnId?: string;
  readonly namespace?: string;
  readonly tool: string;
  readonly arguments: unknown;
  readonly requestId: string | number;
  readonly sourceMessageId?: string;
}

export interface CodexDynamicToolCallResult {
  readonly contentItems: ReadonlyArray<
    | { readonly type: "inputText"; readonly text: string }
    | { readonly type: "inputImage"; readonly imageUrl: string }
  >;
  readonly success: boolean;
}

export type CodexDynamicToolCallHandler = (
  input: CodexDynamicToolCallInput,
) => Promise<CodexDynamicToolCallResult>;

export interface CodexUserInputAnswer {
  answers: string[];
}

export interface CodexSessionContext {
  session: ProviderSession;
  account: CodexAccountSnapshot;
  /** A local child or an SSH owner lease (see `codexAppServerManager.processHandle`). */
  child: CodexAppServerProcess;
  output: readline.Interface;
  pending: Map<PendingRequestKey, PendingRequest>;
  pendingApprovals: Map<ApprovalRequestId, PendingApprovalRequest>;
  pendingUserInputs: Map<ApprovalRequestId, PendingUserInputRequest>;
  collabReceiverTurns: Map<string, TurnId>;
  /**
   * Known child agent threads and their running turn (`null` when idle). Unlike
   * `collabReceiverTurns` it survives the parent turn, because children can outlive it and
   * thread Stop must interrupt each child thread itself (a parent interrupt does not cascade).
   */
  collabChildTurns: Map<string, TurnId | null>;
  activeModelCatalog: CodexModelCatalog;
  effectiveModelSelection: CodexEffectiveModelSelection | undefined;
  nextRequestId: number;
  runtimeVersion?: string | undefined;
  historyGeneration?: number;
  manualCompact?: import("./codexAppServerManager.controls.state.ts").CodexCompactOperation;
  pendingToolCalls?: number;
  ownedTurnId?: TurnId | undefined;
  completedTurnId?: TurnId | undefined;
  retryingTurnId?: TurnId | undefined;
  inspectedTerminal?: {
    readonly turnId: TurnId;
    readonly epoch: number | undefined;
    readonly status: "completed" | "failed";
    readonly generation: number;
  };
  dynamicToolCallHandler?: CodexDynamicToolCallHandler | undefined;
  mcpReadiness?: CodexMcpReadinessTracker | undefined;
  cleanupRemoteWorkspaceBridge?: (() => Promise<void>) | undefined;
  stopping: boolean;
}

export interface JsonRpcError {
  code?: number;
  message?: string;
  data?: unknown;
}

export interface JsonRpcRequest {
  id: string | number;
  method: string;
  params?: unknown;
}

export interface JsonRpcResponse {
  id: string | number;
  result?: unknown;
  error?: JsonRpcError;
}

export interface JsonRpcNotification {
  method: string;
  params?: unknown;
}

export interface CodexAppServerSendTurnInput {
  readonly destinationAdmission?: import("./codexAppServerManager.destination.ts").CodexDestinationAdmission;
  readonly threadId: ThreadId;
  readonly input?: string;
  readonly attachments?: ReadonlyArray<
    { type: "image"; url: string } | { type: "file"; url: string }
  >;
  readonly model?: string;
  readonly serviceTier?: string | null;
  readonly effort?: string;
  readonly interactionMode?: ProviderInteractionMode;
}

export interface CodexAppServerSteerTurnInput {
  readonly threadId: ThreadId;
  readonly input: string;
  readonly expectedTurnId: TurnId;
  readonly clientUserMessageId: string;
}

export interface CodexAppServerStartSessionInput {
  readonly threadId: ThreadId;
  readonly provider?: "codex";
  readonly providerRuntimeExecutionTargetId?: string;
  readonly workspaceExecutionTargetId?: string;
  readonly executionTargetId?: string;
  readonly cwd?: string;
  readonly model?: string;
  readonly effort?: string;
  readonly serviceTier?: string | null;
  readonly customModels?: ReadonlyArray<string>;
  readonly resumeCursor?: unknown;
  readonly binaryPath: string;
  readonly isolatedEndpoint?: string;
  readonly homePath?: string;
  readonly configArgs?: ReadonlyArray<string>;
  readonly expectedMcpServerNames?: ReadonlyArray<string>;
  readonly requiredMcpServerNames?: ReadonlyArray<string>;
  readonly dynamicTools?: ReadonlyArray<CodexDynamicToolSpec>;
  readonly dynamicToolCallHandler?: CodexDynamicToolCallHandler;
  readonly cleanupRemoteWorkspaceBridge?: (() => Promise<void>) | undefined;
  readonly developerInstructions?: string;
  readonly runtimeMode: RuntimeMode;
  readonly sessionEpoch?: number;
}

export interface CodexThreadTurnSnapshot {
  id: TurnId;
  items: unknown[];
  status?: string | undefined;
  error?: unknown;
  completedAt?: string | undefined;
}

export interface CodexThreadSnapshot {
  threadId: string;
  turns: CodexThreadTurnSnapshot[];
  historyMode?: string | undefined;
  nativeStatus?: string | undefined;
  ephemeral?: boolean | undefined;
  metadataFingerprint?: string | undefined;
}

export interface CodexAppServerManagerEvents {
  event: [event: import("@bigbud/contracts").ProviderEvent];
}

// Re-export contract types used across modules
export type {
  ProviderUserInputAnswers,
  ProviderSession,
  RuntimeMode,
  ProviderInteractionMode,
  ProviderRequestKind,
};
