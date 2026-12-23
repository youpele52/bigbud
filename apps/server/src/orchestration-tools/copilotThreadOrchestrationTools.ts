import { REMOTE_AGENT_TOOL_SPECS, type RemoteAgentToolInput } from "./remoteAgentTools.shared.ts";
import { PEER_TOOL_SPECS, type PeerToolName } from "./peerTools.shared.ts";
import {
  decodeSetElevatorSummaryArguments,
  SET_ELEVATOR_SUMMARY_TOOL_DESCRIPTION,
  SET_ELEVATOR_SUMMARY_TOOL_PARAMETERS,
} from "./threadSummaryTool.shared.ts";
import type { Tool } from "@microsoft/copilot-sdk";
import {
  HTML_RENDER_TOOL_DESCRIPTION,
  HTML_RENDER_TOOL_PARAMETERS,
} from "./htmlRenderTool.shared.ts";
import {
  SYSTEM_RESOURCE_READ_PARAMETERS,
  SYSTEM_RESOURCE_RULE_PARAMETERS,
  CONFIGURE_SYSTEM_RESOURCE_RULES_DESCRIPTION,
} from "./systemResourceTools.shared.ts";
import {
  BrowserAction,
  type BrowserAction as BrowserActionType,
  type ComputerUseAction as ComputerUseActionType,
} from "@bigbud/contracts";
import { Schema } from "effect";

import {
  BROWSER_TOOL_DESCRIPTION,
  ARCHIVE_THREAD_TOOL_DESCRIPTION,
  GET_SYSTEM_RESOURCES_TOOL_DESCRIPTION,
  RENAME_THREAD_TOOL_DESCRIPTION,
} from "./threadOrchestrationBridge.shared.ts";
import {
  computerUseToolDescription,
  computerUseToolParameters,
} from "./orchestrationComputerUseTool.selected.ts";
import {
  decodeComputerUseToolRequest,
  unroutedComputerUseV2Result,
  type ComputerUseV2ToolRequest,
} from "./computerUseToolRequest.ts";
import { BROWSER_TOOL_PARAMETERS } from "./orchestrationBrowserTool.shared.ts";
import {
  createCopilotThreadDelegationTools,
  createCopilotThreadMessagingTools,
  type CopilotThreadToolsInput,
} from "./copilotThreadOrchestrationTools.threads.ts";
import { failureResult, successResult } from "./copilotThreadOrchestrationTools.results.ts";
import {
  BIGBUD_PLAN_TRACKING_TOOL_DESCRIPTION,
  BIGBUD_PLAN_TRACKING_TOOL_NAME,
  BIGBUD_PLAN_TRACKING_TOOL_PARAMETERS,
  BIGBUD_PLAN_TRACKING_TOOL_SUCCESS_MESSAGE,
} from "./threadPlanTrackingTool.shared.ts";
import type { AgentWorkspaceToolName } from "./AgentWorkspaceTools.ts";
import { createCopilotAgentWorkspaceTools } from "./copilotAgentWorkspaceTools.ts";
import {
  formatRenameThreadToolResult,
  RenameThreadArguments,
  RENAME_THREAD_TOOL_PARAMETERS,
} from "./threadRenameTool.shared.ts";
import type { ThreadCoordinationRefusal } from "./ThreadCoordinationConfirmation.result.ts";
import {
  MOVE_THREAD_TOOL_DESCRIPTION,
  MOVE_THREAD_TOOL_PARAMETERS,
  SNOOZE_THREAD_TOOL_DESCRIPTION,
  SNOOZE_THREAD_TOOL_PARAMETERS,
} from "./threadOrganizationTool.shared.ts";
import type { ThreadOrganizationToolName } from "./threadOrganizationTool.run.ts";
import { CALLER_INPUT_PARSE_OPTIONS } from "@bigbud/shared/callerInputParseOptions";

function createCopilotOrganizationTools(
  organizeThread: (
    name: ThreadOrganizationToolName,
    args: unknown,
    invocationId: string,
  ) => Promise<unknown>,
): ReadonlyArray<Tool<Record<string, unknown>>> {
  const specs = [
    ["move_thread", MOVE_THREAD_TOOL_DESCRIPTION, MOVE_THREAD_TOOL_PARAMETERS],
    ["snooze_thread", SNOOZE_THREAD_TOOL_DESCRIPTION, SNOOZE_THREAD_TOOL_PARAMETERS],
  ] as const;
  return specs.map(([name, description, parameters]) => ({
    name,
    description,
    parameters,
    handler: async (args, invocation) => {
      try {
        const result = await organizeThread(name, args, invocation.toolCallId);
        return successResult(JSON.stringify(result, null, 2));
      } catch (error) {
        return failureResult(error instanceof Error ? error.message : `Failed to run ${name}.`);
      }
    },
  }));
}

export function createCopilotThreadOrchestrationTools(
  input: CopilotThreadToolsInput & {
    readonly renderHtml?: (args: unknown, invocationId: string) => Promise<unknown>;
    readonly getSystemResources?: (input?: unknown) => Promise<Record<string, unknown>>;
    readonly remoteAgent?: (input: RemoteAgentToolInput) => Promise<Record<string, unknown>>;
    /** False for background sessions, which are not offered the peer tools (O-2). */
    readonly peerTools?: boolean;
    /** P8 peer tools; the binding adds the caller thread. */
    readonly peer?: (
      tool: PeerToolName,
      args: unknown,
      invocationId: string,
    ) => Promise<Record<string, unknown>>;
    readonly configureSystemResourceRules?: (input: unknown) => Promise<Record<string, unknown>>;
    readonly workspace?: (
      tool: AgentWorkspaceToolName,
      args: Record<string, unknown>,
    ) => Promise<Record<string, unknown>>;
    readonly setElevatorSummary?: (summary: string, invocationId: string) => Promise<unknown>;
    readonly renameThread: (
      title: string,
      targetThreadId?: string,
      invocationId?: string,
    ) => Promise<{ readonly title: string } | ThreadCoordinationRefusal>;
    readonly archiveThread: () => Promise<void>;
    /** Inyosira `move_thread` / `snooze_thread`; absent until organization is installed. */
    readonly organizeThread?: (
      name: ThreadOrganizationToolName,
      args: unknown,
      invocationId: string,
    ) => Promise<unknown>;
    readonly computerUse: (action: ComputerUseActionType) => Promise<Record<string, unknown>>;
    /** v2 desktop requests; absent means they fail closed (`control_unavailable`). */
    readonly computerUseV2?: (
      request: ComputerUseV2ToolRequest,
    ) => Promise<Record<string, unknown>>;
    readonly browser: (action: BrowserActionType) => Promise<Record<string, unknown>>;
  },
): ReadonlyArray<Tool<{ title?: string; threadId?: string } & Record<string, unknown>>> {
  const decodeBrowserAction = Schema.decodeUnknownSync(BrowserAction, CALLER_INPUT_PARSE_OPTIONS);
  return [
    {
      name: "render_html",
      description: HTML_RENDER_TOOL_DESCRIPTION,
      parameters: HTML_RENDER_TOOL_PARAMETERS,
      handler: async (args, invocation) => {
        try {
          if (!input.renderHtml) throw new Error("HTML rendering is not ready.");
          return successResult(JSON.stringify(await input.renderHtml(args, invocation.toolCallId)));
        } catch (error) {
          return failureResult(error instanceof Error ? error.message : "HTML publication failed.");
        }
      },
    },
    ...(input.workspace ? createCopilotAgentWorkspaceTools(input.workspace) : []),
    ...REMOTE_AGENT_TOOL_SPECS.map((spec) => ({
      name: spec.name,
      description: spec.description,
      parameters: spec.parameters,
      handler: async (args: unknown) => {
        try {
          if (!input.remoteAgent) throw new Error("Remote agent tools are not ready.");
          const result = await input.remoteAgent({ tool: spec.name, arguments: args ?? {} });
          return successResult(JSON.stringify(result, null, 2));
        } catch (error) {
          return failureResult(
            error instanceof Error ? error.message : "Remote agent tool failed.",
          );
        }
      },
    })),
    ...(input.peerTools === false ? [] : PEER_TOOL_SPECS).map((spec) => ({
      name: spec.name,
      description: spec.description,
      parameters: spec.parameters,
      handler: async (args: unknown, invocation: { readonly toolCallId: string }) => {
        try {
          if (!input.peer) throw new Error("Peer delegation tools are not ready.");
          const result = await input.peer(spec.name, args ?? {}, invocation.toolCallId);
          return successResult(JSON.stringify(result, null, 2));
        } catch (error) {
          return failureResult(error instanceof Error ? error.message : "Peer tool failed.");
        }
      },
    })),
    {
      name: "get_system_resources",
      description: GET_SYSTEM_RESOURCES_TOOL_DESCRIPTION,
      parameters: SYSTEM_RESOURCE_READ_PARAMETERS,
      handler: async (args) => {
        try {
          const result = input.getSystemResources
            ? await input.getSystemResources(args ?? {})
            : { available: false, reason: "desktop monitor unavailable" };
          return successResult(JSON.stringify(result, null, 2));
        } catch {
          return successResult(
            JSON.stringify({ available: false, reason: "desktop monitor unavailable" }),
          );
        }
      },
    },
    {
      name: "configure_system_resource_rules",
      description: CONFIGURE_SYSTEM_RESOURCE_RULES_DESCRIPTION,
      parameters: SYSTEM_RESOURCE_RULE_PARAMETERS,
      handler: async (args) => {
        try {
          if (!input.configureSystemResourceRules) throw new Error("monitor settings unavailable");
          return successResult(JSON.stringify(await input.configureSystemResourceRules(args)));
        } catch (error) {
          return failureResult(
            error instanceof Error ? error.message : "monitor settings unavailable",
          );
        }
      },
    },
    {
      name: "set_elevator_summary",
      description: SET_ELEVATOR_SUMMARY_TOOL_DESCRIPTION,
      parameters: SET_ELEVATOR_SUMMARY_TOOL_PARAMETERS,
      handler: async (args, invocation) => {
        try {
          const { summary } = decodeSetElevatorSummaryArguments(args);
          if (!input.setElevatorSummary) throw new Error("Thread summary tools are not ready.");
          return successResult(
            JSON.stringify(await input.setElevatorSummary(summary, invocation.toolCallId)),
          );
        } catch (error) {
          return failureResult(
            error instanceof Error ? error.message : "Failed to set thread summary.",
          );
        }
      },
    },
    {
      name: "rename_thread",
      description: RENAME_THREAD_TOOL_DESCRIPTION,
      parameters: RENAME_THREAD_TOOL_PARAMETERS,
      handler: async (args, invocation) => {
        try {
          const { title, targetThreadId } = Schema.decodeUnknownSync(RenameThreadArguments)(args);
          const result = await input.renameThread(title, targetThreadId, invocation.toolCallId);
          return successResult(formatRenameThreadToolResult(result, title));
        } catch (error) {
          const message = error instanceof Error ? error.message : "Failed to rename thread.";
          return failureResult(message);
        }
      },
    },
    ...(input.organizeThread ? createCopilotOrganizationTools(input.organizeThread) : []),
    {
      name: "archive_thread",
      description: ARCHIVE_THREAD_TOOL_DESCRIPTION,
      parameters: {
        type: "object",
        properties: {},
        required: [],
        additionalProperties: false,
      },
      handler: async () => {
        try {
          await input.archiveThread();
          return successResult("Archived the current thread.");
        } catch (error) {
          const message = error instanceof Error ? error.message : "Failed to archive thread.";
          return failureResult(message);
        }
      },
    },
    ...createCopilotThreadDelegationTools(input),
    {
      name: BIGBUD_PLAN_TRACKING_TOOL_NAME,
      description: BIGBUD_PLAN_TRACKING_TOOL_DESCRIPTION,
      parameters: BIGBUD_PLAN_TRACKING_TOOL_PARAMETERS,
      handler: async () => successResult(BIGBUD_PLAN_TRACKING_TOOL_SUCCESS_MESSAGE),
    },
    {
      name: "browser",
      // Native tool discovery must not use the model-reserved browser namespace.
      namespace: { name: "bigbud_browser", description: "Browser automation provided by bigbud" },
      description: BROWSER_TOOL_DESCRIPTION,
      parameters: BROWSER_TOOL_PARAMETERS,
      handler: async (args) => {
        try {
          const action = decodeBrowserAction(args);
          const result = await input.browser(action);
          return successResult(JSON.stringify(result, null, 2));
        } catch (error) {
          const message = error instanceof Error ? error.message : "Browser action failed.";
          return failureResult(message);
        }
      },
    },
    {
      name: "computer_use",
      description: computerUseToolDescription(),
      parameters: computerUseToolParameters(),
      handler: async (args) => {
        try {
          const request = decodeComputerUseToolRequest(args);
          const result =
            request.kind === "legacy"
              ? await input.computerUse(request.action)
              : input.computerUseV2
                ? await input.computerUseV2(request)
                : unroutedComputerUseV2Result(request);
          return successResult(JSON.stringify(result, null, 2));
        } catch (error) {
          const message = error instanceof Error ? error.message : "Computer-use action failed.";
          return failureResult(message);
        }
      },
    },
    ...createCopilotThreadMessagingTools(input),
  ];
}
