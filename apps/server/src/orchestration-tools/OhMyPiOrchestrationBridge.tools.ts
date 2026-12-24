import { REMOTE_AGENT_TOOL_SPECS } from "./remoteAgentTools.shared.ts";
import { PEER_TOOL_SPECS } from "./peerTools.shared.ts";
import {
  SYSTEM_RESOURCE_READ_PARAMETERS,
  SYSTEM_RESOURCE_RULE_PARAMETERS,
  CONFIGURE_SYSTEM_RESOURCE_RULES_DESCRIPTION,
} from "./systemResourceTools.shared.ts";
import { BROWSER_TOOL_PARAMETERS } from "./orchestrationBrowserTool.shared.ts";
import {
  computerUseToolDescription,
  computerUseToolParameters,
} from "./orchestrationComputerUseTool.selected.ts";
import { z } from "zod";
import { AGENT_WORKSPACE_TOOL_SPECS } from "./AgentWorkspaceToolSpecs.ts";
import * as thread from "./threadOrchestrationBridge.shared.ts";
import * as organization from "./threadOrganizationTool.shared.ts";
import * as catalog from "./capabilityCatalogTool.shared.ts";
import {
  HTML_RENDER_TOOL_DESCRIPTION,
  HTML_RENDER_TOOL_PARAMETERS,
} from "./htmlRenderTool.shared.ts";
import { RENAME_THREAD_TOOL_PARAMETERS } from "./threadRenameTool.shared.ts";
import {
  SET_ELEVATOR_SUMMARY_TOOL_DESCRIPTION,
  SET_ELEVATOR_SUMMARY_TOOL_PARAMETERS,
} from "./threadSummaryTool.shared.ts";
import { LIST_THREADS_MAX_LIMIT } from "./ThreadOrchestrationTools.listThreads.ts";

const string = { type: "string", minLength: 1 };
function object(properties: Record<string, unknown>, required: string[] = []) {
  return { type: "object", properties, required, additionalProperties: false };
}
const target = object({ threadId: string }, ["threadId"]);
type Args = Record<string, unknown>;
interface Context {
  threadId: string;
  invocationId: string;
  sourceMessageId: string;
}
function tool(
  name: string,
  description: string,
  parameters: Args,
  body: (args: Args, context: Context) => Args,
) {
  // Keep canonical names visible to coordination prompts. Only alias reserved names.
  const alias = name.startsWith("mcp__") ? `bigbud_${name}` : name;
  const validator = z.fromJSONSchema(parameters);
  return {
    definition: { name: alias, description, parameters, loadMode: "essential" },
    request(args: Args, context: Context) {
      // Model choice is deliberately best effort, even for malformed selections.
      const checked = name === "create_thread" ? { ...args, modelSelection: {} } : args;
      if (!validator.safeParse(checked).success) throw new Error(`Invalid arguments for ${alias}.`);
      return body(args, context);
    },
  };
}
const entries = [
  tool(
    "create_thread",
    thread.CREATE_THREAD_WITH_MODEL_CHOICE_TOOL_DESCRIPTION,
    thread.CREATE_THREAD_TOOL_PARAMETERS,
    (
      { title, task, projectId, watchForCompletion, modelSelection },
      { invocationId, sourceMessageId },
    ) => ({
      action: "create_thread",
      title,
      task,
      projectId,
      watchForCompletion: watchForCompletion === true,
      modelSelection,
      invocationId,
      sourceMessageId,
    }),
  ),
  tool(
    "list_available_models",
    thread.LIST_AVAILABLE_MODELS_TOOL_DESCRIPTION,
    thread.LIST_AVAILABLE_MODELS_PARAMETERS,
    ({ limit }) => ({ action: "list_available_models", limit }),
  ),
  tool("get_thread_status", thread.GET_THREAD_STATUS_TOOL_DESCRIPTION, target, ({ threadId }) => ({
    action: "get_status",
    threadId,
  })),
  tool(
    "send_thread_message",
    thread.SEND_THREAD_MESSAGE_TOOL_DESCRIPTION,
    object(
      { threadId: string, message: string, delivery: { type: "string", enum: ["auto", "queue"] } },
      ["threadId", "message"],
    ),
    ({ threadId, message, delivery }, { invocationId }) => ({
      action: "send_thread_message",
      threadId,
      message,
      delivery: delivery ?? "auto",
      invocationId,
    }),
  ),
  tool(
    "list_threads",
    thread.LIST_THREADS_TOOL_DESCRIPTION,
    object({
      projectId: string,
      status: { type: "string", enum: ["active", "archived", "all"] },
      limit: { type: "integer", minimum: 1, maximum: LIST_THREADS_MAX_LIMIT },
      includeExcerpt: { type: "boolean" },
    }),
    ({ projectId, status, limit, includeExcerpt }) => ({
      action: "list_threads",
      projectId,
      status,
      limit,
      includeExcerpt: includeExcerpt === true,
    }),
  ),
  tool("list_pinned_threads", thread.LIST_PINNED_THREADS_TOOL_DESCRIPTION, object({}), () => ({
    action: "list_pinned",
  })),
  tool("pin_thread", thread.PIN_THREAD_TOOL_DESCRIPTION, target, ({ threadId }) => ({
    action: "pin",
    threadId,
  })),
  tool("unpin_thread", thread.UNPIN_THREAD_TOOL_DESCRIPTION, target, ({ threadId }) => ({
    action: "unpin",
    threadId,
  })),
  tool(
    "rename_thread",
    thread.RENAME_THREAD_TOOL_DESCRIPTION,
    RENAME_THREAD_TOOL_PARAMETERS,
    ({ title, targetThreadId }, ctx) => ({ action: "rename", title, targetThreadId, ...ctx }),
  ),
  tool("archive_thread", thread.ARCHIVE_THREAD_TOOL_DESCRIPTION, object({}), (_, { threadId }) => ({
    action: "archive",
    threadId,
  })),
  tool(
    "set_elevator_summary",
    SET_ELEVATOR_SUMMARY_TOOL_DESCRIPTION,
    SET_ELEVATOR_SUMMARY_TOOL_PARAMETERS,
    ({ summary }, ctx) => ({ action: "set_elevator_summary", summary, ...ctx }),
  ),
  tool(
    "move_thread",
    organization.MOVE_THREAD_TOOL_DESCRIPTION,
    organization.MOVE_THREAD_TOOL_PARAMETERS,
    ({ state, targetThreadId }, { threadId, invocationId }) => ({
      action: "move",
      organizationState: state,
      targetThreadId,
      threadId,
      invocationId,
    }),
  ),
  tool(
    "snooze_thread",
    organization.SNOOZE_THREAD_TOOL_DESCRIPTION,
    organization.SNOOZE_THREAD_TOOL_PARAMETERS,
    ({ minutes, targetThreadId }, { threadId, invocationId }) => ({
      action: "snooze",
      durationMinutes: minutes,
      targetThreadId,
      threadId,
      invocationId,
    }),
  ),
  tool(
    "search_capabilities",
    catalog.SEARCH_CAPABILITIES_TOOL_DESCRIPTION,
    catalog.SEARCH_CAPABILITIES_PARAMETERS,
    ({ query }) => ({ action: "search_capabilities", query: query ?? "" }),
  ),
  tool(
    "read_capability_guide",
    catalog.READ_CAPABILITY_GUIDE_TOOL_DESCRIPTION,
    catalog.READ_CAPABILITY_GUIDE_PARAMETERS,
    ({ capabilityId, section }) => ({ action: "read_capability_guide", capabilityId, section }),
  ),
  tool(
    "render_html",
    HTML_RENDER_TOOL_DESCRIPTION,
    HTML_RENDER_TOOL_PARAMETERS,
    (htmlArguments, { invocationId }) => ({ action: "render_html", htmlArguments, invocationId }),
  ),
  // Native OMP browser/computer tools must not shadow the desktop-authorized routes.
  tool(
    "bigbud_browser",
    thread.BROWSER_TOOL_DESCRIPTION,
    BROWSER_TOOL_PARAMETERS,
    (browserAction) => ({ action: "browser", browserAction }),
  ),
  tool(
    "bigbud_computer_use",
    computerUseToolDescription(),
    computerUseToolParameters(),
    (computerUseAction) => ({ action: "computer_use", computerUseAction }),
  ),
  tool(
    "get_system_resources",
    thread.GET_SYSTEM_RESOURCES_TOOL_DESCRIPTION,
    SYSTEM_RESOURCE_READ_PARAMETERS,
    (resourceArguments) => ({ action: "get_system_resources", resourceArguments }),
  ),
  tool(
    "configure_system_resource_rules",
    CONFIGURE_SYSTEM_RESOURCE_RULES_DESCRIPTION,
    SYSTEM_RESOURCE_RULE_PARAMETERS,
    (resourceArguments, { invocationId }) => ({
      action: "configure_system_resource_rules",
      resourceArguments,
      invocationId,
    }),
  ),
  ...REMOTE_AGENT_TOOL_SPECS.map(({ name, description, parameters }) =>
    tool(name, description, parameters, (remoteAgentArguments) => ({
      action: "remote_agent",
      remoteAgentTool: name,
      remoteAgentArguments,
    })),
  ),
  ...PEER_TOOL_SPECS.map(({ name, description, parameters }) =>
    tool(name, description, parameters, (peerArguments, { invocationId }) => ({
      action: "peer",
      peerTool: name,
      peerArguments,
      invocationId,
    })),
  ),
  ...AGENT_WORKSPACE_TOOL_SPECS.map(({ name, description, inputSchema }) =>
    tool(name, description, inputSchema, (workspaceArguments, { invocationId }) => ({
      action: "workspace",
      workspaceTool: name,
      workspaceArguments,
      invocationId,
    })),
  ),
];
export const ohMyPiTools = entries.map((entry) => entry.definition);
export const ohMyPiRequests = new Map(
  entries.map((entry) => [entry.definition.name, entry.request]),
);
if (ohMyPiRequests.size !== entries.length) throw new Error("Duplicate oh-my-pi host tool alias.");
