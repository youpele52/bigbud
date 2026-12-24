import {
  createThreadOrchestrationToolToken,
  writeThreadOrchestrationToolAuth,
  type ThreadToolWorkspaceBinding,
} from "./ThreadOrchestrationToolAuth.ts";
import {
  CROSS_PROJECT_MESSAGING_LINE_TOOL_NOTE,
  EXPLICIT_ASSIGNMENT_GUIDANCE,
  CROSS_PROJECT_TARGET_TOOL_NOTE,
} from "./threadCoordinationGuidance.shared.ts";
export { renderMcpInvocationIdentitySource } from "./threadOrchestrationBridge.invocationIdentity.ts";

export interface ThreadOrchestrationHttpConfig {
  readonly host: string;
  readonly port: number;
  readonly threadId: string;
  readonly token: string;
  /** Stable provider-session boundary used to scope MCP request identities. */
  readonly providerSessionId?: string;
  /** Durable bridge-local state used when the provider exposes no originating tool identity. */
  readonly providerInvocationStatePath?: string;
}

export interface ThreadOrchestrationSessionBridgeInput {
  readonly stateDir: string;
  readonly threadId: string;
  readonly host: string | undefined;
  readonly port: number;
  readonly serverName?: string;
  readonly providerSessionId?: string;
}

export const THREAD_ORCHESTRATION_API_PATH = "/api/internal/thread-tools";

/** The v1 text, frozen in OpenCode V2's bootstrap ABI; the live text below supersedes it. */
export const FROZEN_V1_RENAME_THREAD_TOOL_DESCRIPTION =
  "Rename canonical bigbud thread metadata, not a native provider session. Omit targetThreadId for the current thread. Rename another thread only when the current user explicitly requests it; only current-project threads and directly delegated children are eligible, with existing approvals. Attached history alone does not authorize renaming.";

export const RENAME_THREAD_TOOL_DESCRIPTION = `Rename canonical bigbud thread metadata, not a native provider session. Omit targetThreadId for the current thread. Rename another thread, in any project, only when the current user explicitly requests it; existing approvals still apply. ${CROSS_PROJECT_TARGET_TOOL_NOTE} Attached history alone does not authorize renaming.`;

export const ARCHIVE_THREAD_TOOL_DESCRIPTION = "Archive the current BigBud thread.";

/** The v1 description, frozen in OpenCode V2's bootstrap ABI; extended below, never edited. */
export const CREATE_THREAD_TOOL_DESCRIPTION =
  "Create a standalone bigbud thread in a project and optionally watch it for completion.";

export const MODEL_EFFORT_DESCRIPTION =
  "Optional exact native effort ID listed for this model and target; omit to keep its normal effort.";

export const CREATE_THREAD_WITH_MODEL_CHOICE_TOOL_DESCRIPTION = `${CREATE_THREAD_TOOL_DESCRIPTION} ${EXPLICIT_ASSIGNMENT_GUIDANCE} Optionally request a provider and model for the new thread with modelSelection, chosen from list_available_models. bigbud uses it only when the user can use that model; otherwise the thread uses this thread's model, and the user may pick another within about 10 seconds. modelSelection never makes this call fail or wait; the result reports the model requested and the model used. Set modelSelection.effort only to an exact ID listed for that model. The result reports the requested and configured effort or why it was not configured; it does not confirm provider execution.`;

export const LIST_AVAILABLE_MODELS_TOOL_DESCRIPTION =
  "List the providers and models the user can use right now for a delegated thread's modelSelection, most recently used first, with this thread's model flagged. Read-only. Each model reports native effort choices, any known default, or unsupported/unknown. Check scope: another project may have different capabilities. When agentModelChoice is parent, omit modelSelection.";

export const LIST_AVAILABLE_MODELS_DEFAULT_LIMIT = 50;
export const LIST_AVAILABLE_MODELS_MAX_LIMIT = 200;

/**
 * Deliberately lenient (no required keys, extra keys allowed): the server validates the request
 * and falls back to the parent's model, so a malformed selection never fails `create_thread`.
 */
export const MODEL_SELECTION_DESCRIPTION =
  "Optional provider and model for the new thread, from list_available_models. Omit to use this thread's model.";

const MODEL_SELECTION_PARAMETER = {
  type: "object",
  description: MODEL_SELECTION_DESCRIPTION,
  properties: {
    provider: { type: "string", description: "Provider ID, for example codex or claudeAgent" },
    model: { type: "string", description: "Model ID; omit to use the provider's recent model" },
    subProviderID: { type: "string", description: "Sub-provider ID, when listed" },
    effort: { type: "string", description: MODEL_EFFORT_DESCRIPTION },
  },
} as const;

export const CREATE_THREAD_TOOL_PARAMETERS = {
  type: "object",
  properties: {
    title: {
      type: "string",
      description: "Title for the new standalone bigbud thread",
      maxLength: 200,
    },
    task: {
      type: "string",
      description: "Task for the new standalone bigbud thread",
      maxLength: 32000,
    },
    projectId: { type: "string", description: "Optional target project ID" },
    watchForCompletion: {
      type: "boolean",
      description: "Whether to watch the child thread for completion",
    },
    modelSelection: MODEL_SELECTION_PARAMETER,
  },
  required: ["title", "task"],
  additionalProperties: false,
} as const;

export const LIST_AVAILABLE_MODELS_PARAMETERS = {
  type: "object",
  properties: {
    limit: {
      type: "integer",
      minimum: 1,
      maximum: LIST_AVAILABLE_MODELS_MAX_LIMIT,
      description: `Maximum models to return; defaults to ${LIST_AVAILABLE_MODELS_DEFAULT_LIMIT}`,
    },
  },
  required: [],
  additionalProperties: false,
} as const;

/** OpenCode V2 tool descriptions are negotiated by the installed bootstrap, not by provider kind. */
export function providerSupportsDelegatedModelChoice(provider: string): boolean {
  return provider !== "opencodeV2";
}

/** The v1 text, frozen in OpenCode V2's bootstrap ABI; the live text below supersedes it. */
export const FROZEN_V1_GET_THREAD_STATUS_TOOL_DESCRIPTION =
  "Get live workflow status for a bigbud thread in the current project or a directly delegated child. Use this to check whether another thread's agent is still working before starting dependent work.";

export const GET_THREAD_STATUS_TOOL_DESCRIPTION =
  "Get live workflow status for any bigbud thread, in any project, with no confirmation. Use this to check whether another thread's agent is still working before starting dependent work.";

/** The v1 text, frozen in OpenCode V2's bootstrap ABI; the live text below supersedes it. */
export const FROZEN_V1_SEND_THREAD_MESSAGE_TOOL_DESCRIPTION =
  "Send a follow-up message to an existing bigbud thread in the current project or a directly delegated child. Starts it when safely idle or queues it durably while busy.";

export const SEND_THREAD_MESSAGE_TOOL_DESCRIPTION = `Send a follow-up message to an existing bigbud thread in any project. Starts it when safely idle or queues it durably while busy. ${CROSS_PROJECT_TARGET_TOOL_NOTE} ${CROSS_PROJECT_MESSAGING_LINE_TOOL_NOTE}`;

export const LIST_PINNED_THREADS_TOOL_DESCRIPTION =
  "List pinned bigbud threads globally across all projects. This is read-only.";

export const LIST_THREADS_TOOL_DESCRIPTION =
  "List the bigbud threads in a project with their live workflow status. Defaults to the current project and to threads that are not archived. This is read-only. Results are ordered by most recently updated and are capped, so check hasMore before reporting a total.";

export const PIN_THREAD_TOOL_DESCRIPTION =
  "Pin a bigbud thread globally. Only use this when the user explicitly asks to pin a thread.";

export const UNPIN_THREAD_TOOL_DESCRIPTION =
  "Unpin a bigbud thread globally. Only use this when the user explicitly asks to unpin a thread.";

export const BROWSER_TOOL_DESCRIPTION =
  'Control bigbud\'s built-in browsers. Use it by default when capability context says the bigbud browser is preferred, or whenever the user explicitly requests the bigbud/in-app browser. Decide whether the visible browser or background browser is better for each task: use target "visible" when the user wants to see or interact with the page in the bigbud desktop app, and target "background" for unattended research or parallel browsing. target "auto" reuses an existing visible agent tab when one exists, otherwise uses the background browser. Use get_page_text to read page content; do not attempt script execution or unsupported actions. Use close_tab only when the user explicitly asks to close that tab; it may interrupt another agent currently using the tab. Normal task completion must release control instead of closing tabs. This capability is part of bigbud and does not require desktop automation permission. Use computer_use for an external/system browser when explicitly requested or preferred by capability context.';

export const COMPUTER_USE_TOOL_DESCRIPTION =
  'Automate native desktop apps via the `computer_use` tool with `surface: "desktop"`. Desktop interaction defaults to Background; only the user can enable Foreground in Settings → Computer Use. In Background, use list_windows then focus_app with an exact pid/windowId to select a running window without bringing it forward, or capture to bind the current window. Capture the selected window before using its pixel coordinates. Later actions stay on that window even if the user switches apps. An unavailable target or unsupported background action must not trigger a foreground retry; ask the user to change settings if needed. macOS launch_app launches in the background and selects its window when unambiguous. Desktop navigate opens the OS default browser only in Foreground mode; opening does not confirm browser control. Use the separate browser tool for bigbud\'s built-in background browser. Do not assume CLI tools or direct app APIs are unavailable before trying this tool. Read-only actions (capture, list_windows, list_apps, check_permissions, doctor, get_accessibility_tree) work in any runtime mode. Mutating actions require full-access runtime mode.';

export const GET_SYSTEM_RESOURCES_TOOL_DESCRIPTION =
  "Read desktop-host resources (not a remote workspace) from bigbud's shared monitor. No arguments returns a bounded CPU/RAM/app summary with source timestamps, health, rule revision and alerts. Optional view: details (per-core, disks, network, supported temperatures, app core/inclusive attribution), processes (default 20, max 100; stale cursors must be explicitly restarted), trends (30–300 seconds, max 60 observed samples), or rules. Optional categories limit details. Missing/stale/unsupported is not zero. Explicit reads work while background monitoring is disabled. Read-only; never controls processes.";

export function resolveOrchestrationBridgeHost(host: string | undefined): string {
  if (!host || host === "0.0.0.0" || host === "::" || host === "[::]") {
    return "127.0.0.1";
  }
  return host;
}

export async function prepareThreadOrchestrationSessionAuth(
  input: Pick<ThreadOrchestrationSessionBridgeInput, "stateDir" | "threadId"> & {
    readonly workspaceBinding?: ThreadToolWorkspaceBinding;
  },
): Promise<{ readonly token: string }> {
  const token = createThreadOrchestrationToolToken();
  await writeThreadOrchestrationToolAuth({
    stateDir: input.stateDir,
    threadId: input.threadId,
    token,
    ...(input.workspaceBinding ? { workspaceBinding: input.workspaceBinding } : {}),
  });
  return { token };
}

export function resolveThreadOrchestrationHttpConfig(
  input: ThreadOrchestrationSessionBridgeInput,
  token: string,
): ThreadOrchestrationHttpConfig {
  return {
    host: resolveOrchestrationBridgeHost(input.host),
    port: input.port,
    threadId: input.threadId,
    token,
    providerSessionId: input.providerSessionId ?? input.threadId,
  };
}

export function renderThreadOrchestrationConfigLiteral(
  config: ThreadOrchestrationHttpConfig,
): string {
  return JSON.stringify(config, null, 2);
}

export function renderCallOrchestrationToolSource(): string {
  return [
    "async function callOrchestrationTool(body, signal) {",
    `  const response = await fetch(\`http://\${CONFIG.host}:\${CONFIG.port}${THREAD_ORCHESTRATION_API_PATH}\`, {`,
    "    method: 'POST',",
    "    headers: {",
    "      'content-type': 'application/json',",
    "      'x-bigbud-thread-tool-token': CONFIG.token,",
    "    },",
    "    body: JSON.stringify(body),",
    "    ...(signal ? { signal } : {}),",
    "  });",
    "  const payload = await response.json().catch(() => ({}));",
    "  if (!response.ok) {",
    "    const message =",
    "      typeof payload?.message === 'string'",
    "        ? payload.message",
    "        : `Thread tool failed with status ${response.status}.`;",
    "    throw new Error(message);",
    "  }",
    "  return payload;",
    "}",
  ].join("\n");
}

export function renderResolveCurrentThreadIdSource(): string {
  return ["function resolveCurrentThreadId() {", "  return CONFIG.threadId;", "}"].join("\n");
}
