import {
  dispatchCodexDestination,
  type CodexDestinationDispatcher,
} from "./codexThreadDynamicTools.destination.ts";
import { isRemoteAgentToolName } from "./remoteAgentTools.shared.ts";
import { isPeerToolName } from "./peerTools.shared.ts";
import { createHash } from "node:crypto";

import {
  BrowserAction,
  MessageId,
  ProjectId,
  ThreadId,
  type BrowserResult,
  type ComputerUseResult,
} from "@bigbud/contracts";
import { Effect, Schema } from "effect";

import type {
  CodexDynamicToolCallHandler,
  CodexDynamicToolCallResult,
} from "../codex/codexAppServerManager.types.ts";
import { getThreadOrchestrationToolDispatcher } from "./ThreadOrchestrationToolDispatcher.ts";
import {
  readCapabilityGuide,
  searchCapabilities,
  type CapabilityGuideSection,
} from "../capabilities/CapabilityCatalog.operations.ts";
import { getEffectiveCapabilityCatalog } from "../capabilities/CapabilityCatalog.dynamic.ts";
import { BIGBUD_ORCHESTRATION_NAMESPACE } from "./codexThreadDynamicTools.specs.ts";
import { normalizeListThreadsStatus } from "./ThreadOrchestrationTools.listThreads.ts";
import { AGENT_WORKSPACE_TOOL_NAMES, type AgentWorkspaceToolName } from "./AgentWorkspaceTools.ts";
import { formatRenameThreadToolResult, RenameThreadArguments } from "./threadRenameTool.shared.ts";
import { decodeSetElevatorSummaryArguments } from "./threadSummaryTool.shared.ts";
import { runThreadOrganizationTool } from "./threadOrganizationTool.run.ts";
import {
  decodeComputerUseToolRequest,
  dispatchComputerUseToolRequest,
} from "./computerUseToolRequest.ts";
import { CALLER_INPUT_PARSE_OPTIONS } from "@bigbud/shared/callerInputParseOptions";

export { createCodexThreadOrchestrationDynamicTools } from "./codexThreadDynamicTools.specs.ts";

const decodeBrowserAction = Schema.decodeUnknownSync(BrowserAction, CALLER_INPUT_PARSE_OPTIONS);

function inputText(text: string): CodexDynamicToolCallResult["contentItems"][number] {
  return { type: "inputText", text };
}

function inputImage(
  result: Pick<ComputerUseResult | BrowserResult, "screenshot">,
): CodexDynamicToolCallResult["contentItems"][number] | null {
  const screenshot = result.screenshot;
  if (!screenshot?.mimeType || !screenshot.dataBase64) {
    return null;
  }
  return {
    type: "inputImage",
    imageUrl: `data:${screenshot.mimeType};base64,${screenshot.dataBase64}`,
  };
}

export function createCodexThreadOrchestrationDynamicToolHandler(
  threadId: ThreadId,
  sourceMessageId: MessageId = MessageId.make(
    createHash("sha256").update(`codex:${threadId}`).digest("hex"),
  ),
  destination?: CodexDestinationDispatcher,
): CodexDynamicToolCallHandler {
  return async (input) => {
    const {
      namespace,
      tool,
      arguments: args,
      requestId,
      sourceMessageId: requestSource,
      turnId,
    } = input;
    if (namespace !== BIGBUD_ORCHESTRATION_NAMESPACE) {
      throw new Error(`Unsupported dynamic tool namespace: ${namespace ?? "<none>"}`);
    }

    if (destination || tool.startsWith("destination_"))
      return dispatchCodexDestination(threadId, input, destination);
    const dispatcher = getThreadOrchestrationToolDispatcher();
    if (!dispatcher) throw new Error("Thread orchestration tools are not ready.");
    const capabilityCatalog = getEffectiveCapabilityCatalog(threadId);

    if (isRemoteAgentToolName(tool)) {
      if (!dispatcher.remoteAgent) throw new Error("Remote agent tools are not ready.");
      const result = await Effect.runPromise(dispatcher.remoteAgent({ tool, arguments: args }));
      return { contentItems: [inputText(JSON.stringify(result, null, 2))], success: true };
    }
    if (isPeerToolName(tool)) {
      if (!dispatcher.peer) throw new Error("Peer delegation tools are not ready.");
      const invocationId = JSON.stringify([turnId ?? requestSource ?? sourceMessageId, requestId]);
      const peerInput = { callerThreadId: threadId, invocationId, tool, arguments: args };
      const result = await Effect.runPromise(dispatcher.peer(peerInput));
      return { contentItems: [inputText(JSON.stringify(result, null, 2))], success: true };
    }
    if (AGENT_WORKSPACE_TOOL_NAMES.includes(tool as AgentWorkspaceToolName)) {
      if (!dispatcher.workspace) throw new Error("Workspace tools are not ready.");
      const result = await Effect.runPromise(
        dispatcher.workspace({
          callerThreadId: threadId,
          tool: tool as AgentWorkspaceToolName,
          arguments: args && typeof args === "object" ? (args as Record<string, unknown>) : {},
        }),
      );
      return { contentItems: [inputText(JSON.stringify(result, null, 2))], success: true };
    }

    switch (tool) {
      case "render_html": {
        if (!dispatcher.renderHtml) throw new Error("HTML rendering is not ready.");
        const result = await Effect.runPromise(
          dispatcher.renderHtml({
            threadId,
            ...(turnId ? { expectedTurnId: turnId } : {}),
            invocationId: JSON.stringify([turnId ?? requestSource ?? sourceMessageId, requestId]),
            arguments: args,
          }),
        );
        return { contentItems: [inputText(JSON.stringify(result))], success: true };
      }
      case "configure_system_resource_rules": {
        if (!dispatcher.configureSystemResourceRules)
          throw new Error("monitor settings unavailable");
        const result = await Effect.runPromise(dispatcher.configureSystemResourceRules(args));
        return { contentItems: [inputText(JSON.stringify(result))], success: true };
      }
      case "get_system_resources": {
        const result = dispatcher.getSystemResources
          ? await Effect.runPromise(dispatcher.getSystemResources(args ?? {}))
          : { available: false, reason: "desktop monitor unavailable" };
        return { contentItems: [inputText(JSON.stringify(result, null, 2))], success: true };
      }
      case "search_capabilities": {
        const argRecord =
          args && typeof args === "object" ? (args as Record<string, unknown>) : null;
        const query = typeof argRecord?.query === "string" ? argRecord.query : "";
        return {
          contentItems: [
            inputText(JSON.stringify(searchCapabilities(query, capabilityCatalog), null, 2)),
          ],
          success: true,
        };
      }
      case "read_capability_guide": {
        const argRecord =
          args && typeof args === "object" ? (args as Record<string, unknown>) : null;
        const capabilityId =
          typeof argRecord?.capabilityId === "string" ? argRecord.capabilityId.trim() : "";
        if (capabilityId.length === 0) {
          throw new Error("Capability ID is required.");
        }
        const section =
          typeof argRecord?.section === "string"
            ? (argRecord.section as CapabilityGuideSection)
            : undefined;
        return {
          contentItems: [
            inputText(
              JSON.stringify(
                readCapabilityGuide({
                  capabilityId,
                  ...(capabilityCatalog ? { catalog: capabilityCatalog } : {}),
                  ...(section ? { section } : {}),
                }),
                null,
                2,
              ),
            ),
          ],
          success: true,
        };
      }
      case "set_elevator_summary": {
        if (!dispatcher.setElevatorSummary) throw new Error("Thread summary tools are not ready.");
        const { summary } = decodeSetElevatorSummaryArguments(args);
        const result = await Effect.runPromise(
          dispatcher.setElevatorSummary({
            threadId,
            summary,
            invocationId: String(requestId),
            sourceMessageId: MessageId.make(requestSource ?? sourceMessageId),
          }),
        );
        return { contentItems: [inputText(JSON.stringify(result))], success: true };
      }
      case "rename_thread": {
        const renameArgs = Schema.decodeUnknownSync(RenameThreadArguments)(args);
        const title = renameArgs.title.trim();
        if (title.length === 0) {
          throw new Error("Thread title cannot be empty.");
        }
        const result = await Effect.runPromise(
          dispatcher.rename({
            threadId,
            title,
            ...(renameArgs.targetThreadId !== undefined
              ? { targetThreadId: ThreadId.make(renameArgs.targetThreadId.trim()) }
              : {}),
            invocationId: String(requestId),
            sourceMessageId: MessageId.make(requestSource ?? sourceMessageId),
          }),
        );
        return {
          contentItems: [inputText(formatRenameThreadToolResult(result, title))],
          success: true,
        };
      }
      case "move_thread":
      case "snooze_thread": {
        const result = await runThreadOrganizationTool({
          dispatcher,
          name: tool,
          args,
          threadId,
          invocationId: String(requestId),
        });
        return { contentItems: [inputText(JSON.stringify(result, null, 2))], success: true };
      }
      case "archive_thread": {
        await Effect.runPromise(dispatcher.archive({ threadId }));
        return {
          contentItems: [inputText("Archived the current thread.")],
          success: true,
        };
      }
      case "create_thread": {
        const argRecord =
          args && typeof args === "object" ? (args as Record<string, unknown>) : null;
        const title = typeof argRecord?.title === "string" ? argRecord.title.trim() : "";
        const task = typeof argRecord?.task === "string" ? argRecord.task.trim() : "";
        if (title.length === 0) {
          throw new Error("Thread title cannot be empty.");
        }
        if (task.length === 0) {
          throw new Error("Thread task cannot be empty.");
        }
        const projectId =
          typeof argRecord?.projectId === "string" ? argRecord.projectId.trim() : "";
        const result = await Effect.runPromise(
          dispatcher.createThread
            ? dispatcher.createThread({
                callerThreadId: threadId,
                sourceMessageId: MessageId.make(requestSource ?? sourceMessageId),
                invocationId: String(requestId),
                title,
                task,
                ...(projectId ? { projectId: ProjectId.make(projectId) } : {}),
                watchForCompletion: argRecord?.watchForCompletion === true,
                // Raw: the server validates it and falls back rather than failing (Goal 11).
                ...(argRecord?.modelSelection !== undefined
                  ? { modelSelection: argRecord.modelSelection }
                  : {}),
              })
            : Effect.fail(new Error("Thread creation is not ready.")),
        );
        return {
          contentItems: [inputText(JSON.stringify(result, null, 2))],
          success: true,
        };
      }
      case "list_available_models": {
        const argRecord =
          args && typeof args === "object" ? (args as Record<string, unknown>) : null;
        const result = await Effect.runPromise(
          dispatcher.listAvailableModels
            ? dispatcher.listAvailableModels({
                callerThreadId: threadId,
                ...(typeof argRecord?.limit === "number" ? { limit: argRecord.limit } : {}),
              })
            : Effect.fail(new Error("Model listing is not ready.")),
        );
        return { contentItems: [inputText(JSON.stringify(result, null, 2))], success: true };
      }
      case "get_thread_status": {
        const argRecord =
          args && typeof args === "object" ? (args as Record<string, unknown>) : null;
        const targetThreadId =
          typeof argRecord?.threadId === "string" ? argRecord.threadId.trim() : "";
        if (targetThreadId.length === 0) {
          throw new Error("Thread ID is required.");
        }
        const status = await Effect.runPromise(
          dispatcher.getStatus({
            callerThreadId: threadId,
            threadId: ThreadId.make(targetThreadId),
          }),
        );
        return {
          contentItems: [inputText(JSON.stringify(status, null, 2))],
          success: true,
        };
      }
      case "send_thread_message": {
        const argRecord =
          args && typeof args === "object" ? (args as Record<string, unknown>) : null;
        const targetThreadId =
          typeof argRecord?.threadId === "string" ? argRecord.threadId.trim() : "";
        const message = typeof argRecord?.message === "string" ? argRecord.message.trim() : "";
        if (!targetThreadId || !message) throw new Error("Thread ID and message are required.");
        const delivery = argRecord?.delivery === "queue" ? "queue" : "auto";
        const result = await Effect.runPromise(
          dispatcher.sendMessage
            ? dispatcher.sendMessage({
                callerThreadId: threadId,
                threadId: ThreadId.make(targetThreadId),
                message,
                delivery,
                invocationId: String(requestId),
              })
            : Effect.fail(new Error("Thread messaging is not ready.")),
        );
        return { contentItems: [inputText(JSON.stringify(result, null, 2))], success: true };
      }
      case "list_threads": {
        const argRecord =
          args && typeof args === "object" ? (args as Record<string, unknown>) : null;
        const projectId =
          typeof argRecord?.projectId === "string" ? argRecord.projectId.trim() : "";
        const result = await Effect.runPromise(
          dispatcher.listThreads
            ? dispatcher.listThreads({
                callerThreadId: threadId,
                ...(projectId ? { projectId: ProjectId.make(projectId) } : {}),
                status: normalizeListThreadsStatus(argRecord?.status),
                ...(typeof argRecord?.limit === "number" ? { limit: argRecord.limit } : {}),
                includeExcerpt: argRecord?.includeExcerpt === true,
              })
            : Effect.fail(new Error("Thread listing is not ready.")),
        );
        return { contentItems: [inputText(JSON.stringify(result, null, 2))], success: true };
      }
      case "list_pinned_threads": {
        const result = await Effect.runPromise(dispatcher.listPinned({ callerThreadId: threadId }));
        return {
          contentItems: [inputText(JSON.stringify(result, null, 2))],
          success: true,
        };
      }
      case "pin_thread":
      case "unpin_thread": {
        const argRecord =
          args && typeof args === "object" ? (args as Record<string, unknown>) : null;
        const targetThreadId =
          typeof argRecord?.threadId === "string" ? argRecord.threadId.trim() : "";
        if (targetThreadId.length === 0) {
          throw new Error("Thread ID is required.");
        }
        const result = await Effect.runPromise(
          dispatcher.setPinned({
            callerThreadId: threadId,
            threadId: ThreadId.make(targetThreadId),
            pinned: tool === "pin_thread",
          }),
        );
        return {
          contentItems: [inputText(JSON.stringify(result, null, 2))],
          success: true,
        };
      }
      case "computer_use": {
        const request = decodeComputerUseToolRequest(args);
        const result = await Effect.runPromise(
          dispatchComputerUseToolRequest(dispatcher, threadId, request),
        );
        return {
          contentItems: [
            inputText(JSON.stringify(result, null, 2)),
            ...["screenshot" in result ? inputImage(result) : null].flatMap((item) =>
              item ? [item] : [],
            ),
          ],
          success: true,
        };
      }
      case "browser": {
        const action = decodeBrowserAction(args);
        const result = await Effect.runPromise(dispatcher.browser({ threadId, action }));
        return {
          contentItems: [
            inputText(JSON.stringify(result, null, 2)),
            ...[inputImage(result)].flatMap((item) => (item ? [item] : [])),
          ],
          success: true,
        };
      }
      default:
        throw new Error(`Unsupported dynamic tool: ${tool}`);
    }
  };
}
