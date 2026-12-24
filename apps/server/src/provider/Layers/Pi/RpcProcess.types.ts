import type { ChildProcessWithoutNullStreams } from "node:child_process";
import type { PiThinkingLevel } from "@bigbud/contracts";

import type { PiOrchestrationBridge } from "../../../orchestration-tools/PiOrchestrationBridge.ts";
import type { ProviderRuntimeTarget } from "../../../provider-runtime/providerRuntimeTarget.ts";
import type { WorkspaceTarget } from "../../../workspace-target/workspaceTarget.ts";
import type { RemoteWorkspaceReadinessProbe } from "../../../remote-workspace-bridge/remoteWorkspaceReadiness.ts";
import type { PiRpcOwnerBinding } from "./RpcProcess.owner.ts";

export interface PiRpcImage {
  readonly type: "image";
  readonly data: string;
  readonly mimeType: string;
}

export interface PiRpcModel {
  readonly id: string;
  readonly name: string;
  readonly provider: string;
  readonly reasoning?: boolean;
  readonly thinkingLevelMap?: Partial<Record<PiThinkingLevel, string | null>>;
}

export interface PiRpcSlashCommand {
  readonly name: string;
  readonly description?: string;
  readonly source?: "extension" | "prompt" | "skill";
  readonly path?: string;
  readonly location?: "user" | "project" | "path";
}

export interface PiRpcSessionState {
  readonly model?: PiRpcModel | null;
  readonly thinkingLevel?: PiThinkingLevel;
  readonly isStreaming?: boolean;
  readonly isCompacting?: boolean;
  readonly pendingMessageCount?: number;
  readonly sessionFile?: string;
  readonly sessionId?: string;
  readonly sessionName?: string;
}

export type PiRpcRequestCommand =
  | { readonly type: "get_state" }
  | { readonly type: "get_messages" }
  | { readonly type: "get_available_models" }
  | { readonly type: "get_commands" }
  | { readonly type: "set_model"; readonly provider: string; readonly modelId: string }
  | { readonly type: "set_thinking_level"; readonly level: PiThinkingLevel }
  | {
      readonly type: "prompt";
      readonly message: string;
      readonly images?: ReadonlyArray<PiRpcImage>;
      readonly streamingBehavior?: "steer" | "followUp";
    }
  | {
      readonly type: "steer";
      readonly message: string;
      readonly images?: ReadonlyArray<PiRpcImage>;
    }
  | {
      readonly type: "follow_up";
      readonly message: string;
      readonly images?: ReadonlyArray<PiRpcImage>;
    }
  | { readonly type: "abort" }
  | { readonly type: "set_steering_mode"; readonly mode: "all" | "one-at-a-time" }
  | { readonly type: "set_follow_up_mode"; readonly mode: "all" | "one-at-a-time" }
  | { readonly type: "set_auto_compaction"; readonly enabled: boolean }
  | { readonly type: "set_auto_retry"; readonly enabled: boolean }
  | { readonly type: "compact"; readonly customInstructions?: string };

export type PiRpcWriteOnlyCommand =
  | {
      readonly type: "extension_ui_response";
      readonly id: string;
      readonly value: string;
    }
  | {
      readonly type: "extension_ui_response";
      readonly id: string;
      readonly confirmed: boolean;
    }
  | {
      readonly type: "extension_ui_response";
      readonly id: string;
      readonly cancelled: true;
    };

export type PiRpcCommand = (PiRpcRequestCommand & { readonly id?: string }) | PiRpcWriteOnlyCommand;

export interface PiRpcResponse<TData = unknown> {
  readonly id?: string;
  readonly type: "response";
  readonly command: string;
  readonly success: boolean;
  readonly data?: TData;
  readonly error?: string;
}

export type PiRpcAssistantMessageEvent =
  | {
      readonly type: "start";
      readonly partial?: Record<string, unknown>;
    }
  | {
      readonly type: "text_start";
      readonly contentIndex: number;
      readonly partial?: Record<string, unknown>;
    }
  | {
      readonly type: "text_delta";
      readonly contentIndex: number;
      readonly delta: string;
      readonly partial?: Record<string, unknown>;
    }
  | {
      readonly type: "text_end";
      readonly contentIndex: number;
      readonly content: string;
      readonly partial?: Record<string, unknown>;
    }
  | {
      readonly type: "thinking_start";
      readonly contentIndex: number;
      readonly partial?: Record<string, unknown>;
    }
  | {
      readonly type: "thinking_delta";
      readonly contentIndex: number;
      readonly delta: string;
      readonly partial?: Record<string, unknown>;
    }
  | {
      readonly type: "thinking_end";
      readonly contentIndex: number;
      readonly content: string;
      readonly partial?: Record<string, unknown>;
    }
  | {
      readonly type: "toolcall_start";
      readonly contentIndex: number;
      readonly partial?: Record<string, unknown>;
    }
  | {
      readonly type: "toolcall_delta";
      readonly contentIndex: number;
      readonly delta: string;
      readonly partial?: Record<string, unknown>;
    }
  | {
      readonly type: "toolcall_end";
      readonly contentIndex: number;
      readonly toolCall: Record<string, unknown>;
      readonly partial?: Record<string, unknown>;
    }
  | {
      readonly type: "done";
      readonly reason: string;
      readonly message: Record<string, unknown>;
    }
  | {
      readonly type: "error";
      readonly reason: string;
      readonly error: Record<string, unknown>;
    };

export type PiRpcExtensionUIRequest =
  | {
      readonly type: "extension_ui_request";
      readonly id: string;
      readonly method: "select";
      readonly title: string;
      readonly options: ReadonlyArray<string>;
      readonly timeout?: number;
    }
  | {
      readonly type: "extension_ui_request";
      readonly id: string;
      readonly method: "confirm";
      readonly title: string;
      readonly message: string;
      readonly timeout?: number;
    }
  | {
      readonly type: "extension_ui_request";
      readonly id: string;
      readonly method: "input";
      readonly title: string;
      readonly placeholder?: string;
      readonly timeout?: number;
    }
  | {
      readonly type: "extension_ui_request";
      readonly id: string;
      readonly method: "editor";
      readonly title: string;
      readonly prefill?: string;
    }
  | {
      readonly type: "extension_ui_request";
      readonly id: string;
      readonly method: "notify";
      readonly message: string;
      readonly notifyType?: "info" | "warning" | "error";
    }
  | {
      readonly type: "extension_ui_request";
      readonly id: string;
      readonly method: "setStatus";
      readonly statusKey: string;
      readonly statusText: string | undefined;
    }
  | {
      readonly type: "extension_ui_request";
      readonly id: string;
      readonly method: "setWidget";
      readonly widgetKey: string;
      readonly widgetLines: ReadonlyArray<string> | undefined;
      readonly widgetPlacement?: "aboveEditor" | "belowEditor";
    }
  | {
      readonly type: "extension_ui_request";
      readonly id: string;
      readonly method: "setTitle";
      readonly title: string;
    }
  | {
      readonly type: "extension_ui_request";
      readonly id: string;
      readonly method: "set_editor_text";
      readonly text: string;
    };

export interface PiRpcToolResult {
  readonly content?: ReadonlyArray<Record<string, unknown>>;
  readonly details?: unknown;
}

export type PiRpcStdoutEvent =
  | { readonly type: "agent_start" }
  | { readonly type: "agent_end" }
  | { readonly type: "agent_settled"; readonly aborted?: boolean }
  | {
      readonly type: "turn_start";
      readonly turnIndex?: number;
      readonly timestamp?: number;
    }
  | {
      readonly type: "turn_end";
      readonly turnIndex?: number;
      readonly message?: Record<string, unknown>;
      readonly toolResults?: unknown;
    }
  | {
      readonly type: "message_start";
      readonly message: Record<string, unknown>;
    }
  | {
      readonly type: "message_update";
      readonly message: Record<string, unknown>;
      readonly assistantMessageEvent?: PiRpcAssistantMessageEvent;
    }
  | {
      readonly type: "message_end";
      readonly message: Record<string, unknown>;
    }
  | {
      readonly type: "tool_execution_start";
      readonly toolCallId: string;
      readonly toolName: string;
      readonly args?: Record<string, unknown>;
    }
  | {
      readonly type: "tool_execution_update";
      readonly toolCallId: string;
      readonly toolName: string;
      readonly args?: Record<string, unknown>;
      readonly partialResult?: PiRpcToolResult;
    }
  | {
      readonly type: "tool_execution_end";
      readonly toolCallId: string;
      readonly toolName: string;
      readonly result?: unknown;
      readonly isError?: boolean;
    }
  | {
      readonly type: "queue_update";
      readonly steering?: ReadonlyArray<string>;
      readonly followUp?: ReadonlyArray<string>;
    }
  | {
      readonly type: "compaction_start";
      readonly reason?: string;
    }
  | {
      readonly type: "compaction_end";
      readonly reason?: string;
      readonly result?: Record<string, unknown>;
      readonly aborted?: boolean;
      readonly willRetry?: boolean;
      readonly errorMessage?: string;
    }
  | {
      readonly type: "auto_retry_start";
      readonly attempt?: number;
      readonly maxAttempts?: number;
      readonly delayMs?: number;
      readonly errorMessage?: string;
    }
  | {
      readonly type: "auto_retry_end";
      readonly success?: boolean;
      readonly attempt?: number;
      readonly finalError?: string;
    }
  | {
      readonly type: "extension_error";
      readonly extensionPath?: string;
      readonly event?: string;
      readonly error?: string;
    }
  | PiRpcExtensionUIRequest;

export type PiRpcStdoutMessage = PiRpcResponse | PiRpcStdoutEvent;

export interface PiRpcProcessOptions {
  readonly remoteWorkspaceReadinessProbe?: RemoteWorkspaceReadinessProbe;
  readonly binaryPath: string;
  readonly providerRuntimeTarget: ProviderRuntimeTarget;
  readonly workspaceTarget: WorkspaceTarget;
  readonly sessionFile?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly orchestrationBridge?: PiOrchestrationBridge;
  /**
   * Selected dev SSH owner port plus its exact provider session scope. When present, remote Pi
   * starts only through this typed lease; the legacy SSH child is never spawned.
   */
  readonly ownerBinding?: PiRpcOwnerBinding;
}

export interface PiRpcProcess {
  readonly supportsAgentSettled?: boolean;
  readonly supportsPromptDisposition?: boolean;
  /** Present only for a locally spawned Pi child. Owner leases never fabricate one. */
  readonly child?: ChildProcessWithoutNullStreams;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd?: string;
  readonly stderrTail: () => string;
  readonly request: <TData = unknown>(
    command: PiRpcRequestCommand & { readonly id?: string },
    timeoutMs?: number,
  ) => Promise<PiRpcResponse<TData>>;
  readonly write: (command: PiRpcCommand) => Promise<void>;
  readonly subscribe: (listener: (message: PiRpcStdoutMessage) => void) => () => void;
  /** Confirmed teardown of this exact transport (child signal path or owner lease cancel). */
  readonly stop: () => Promise<void>;
  /** False once the transport ended, whatever ended it. */
  readonly isAlive: () => boolean;
  /** Observes the single transport end; returns an unsubscribe. */
  readonly onExit: (listener: () => void) => () => void;
}
