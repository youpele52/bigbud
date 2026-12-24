/** ACP handshake, permission answering and evidence helpers shared by every step. */
import type { AcpClient, InboundMessage, RpcResult } from "./rpc.ts";

export const PROMPT_TIMEOUT_MS = 90_000;
export const REQUEST_TIMEOUT_MS = 30_000;

export const INITIALIZE_PARAMS = {
  protocolVersion: 1,
  clientCapabilities: {
    fs: { readTextFile: false, writeTextFile: false },
    terminal: false,
    // Without form elicitation agy 1.6.1 cancels ask_question and prints the question as text.
    elicitation: { form: {} },
  },
  clientInfo: { name: "bigbud-qualification", version: "0" },
};

export interface Handshake {
  readonly initialize: RpcResult;
  readonly authenticate?: RpcResult;
  readonly sessionNew?: RpcResult;
  readonly sessionId?: string;
  readonly msToInitialize?: number;
  readonly msToSessionNew?: number;
}

export interface McpServerEntry {
  readonly name: string;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly env: ReadonlyArray<{ name: string; value: string }>;
}

export async function handshake(
  client: AcpClient,
  cwd: string,
  options: {
    authenticate?: boolean;
    mcpServers?: ReadonlyArray<McpServerEntry>;
    meta?: unknown;
    skipSession?: boolean;
  } = {},
): Promise<Handshake> {
  const initialize = await client.request("initialize", INITIALIZE_PARAMS, REQUEST_TIMEOUT_MS);
  const msToInitialize = client.elapsed();
  if (!initialize.ok) return { initialize, msToInitialize };
  let authenticate: RpcResult | undefined;
  if (options.authenticate !== false) {
    authenticate = await client.request(
      "authenticate",
      { methodId: "oauth-personal" },
      REQUEST_TIMEOUT_MS,
    );
    if (!authenticate.ok) return { initialize, authenticate, msToInitialize };
  }
  if (options.skipSession)
    return { initialize, ...(authenticate ? { authenticate } : {}), msToInitialize };
  const sessionNew = await client.request(
    "session/new",
    {
      cwd,
      mcpServers: options.mcpServers ?? [],
      ...(options.meta !== undefined ? { _meta: options.meta } : {}),
    },
    REQUEST_TIMEOUT_MS,
  );
  const sessionId = sessionNew.ok
    ? (sessionNew.result as { sessionId?: string }).sessionId
    : undefined;
  return {
    initialize,
    ...(authenticate ? { authenticate } : {}),
    sessionNew,
    ...(sessionId ? { sessionId } : {}),
    msToInitialize,
    msToSessionNew: client.elapsed(),
  };
}

export interface PermissionOption {
  readonly optionId: string;
  readonly kind?: string;
  readonly name?: string;
}

interface PermissionParams {
  readonly sessionId?: string;
  readonly toolCall?: { readonly toolCallId?: string; readonly title?: string };
  readonly options?: ReadonlyArray<PermissionOption>;
}

export function isQuestion(params: PermissionParams): boolean {
  return (params.toolCall?.toolCallId ?? "").startsWith("interaction_");
}

/**
 * Qualification-only policy: answer a question with its first option and allow
 * everything else once. Never selects an "always" option.
 */
export function selectedReply(optionId: string) {
  return { result: { outcome: { outcome: "selected", optionId } } };
}

/** agy 1.6.1 sends `elicitation/create`; the ACP draft names it `session/elicitation`. */
export const ELICITATION_METHODS = new Set(["elicitation/create", "session/elicitation"]);

interface ElicitationProperty {
  readonly enum?: ReadonlyArray<string>;
  readonly oneOf?: ReadonlyArray<{ readonly const?: string }>;
}

/** Answer every agy `qN` question with its first choice (1-based string indices). */
export function answerElicitation(params: unknown) {
  const schema = (
    params as { requestedSchema?: { properties?: Record<string, ElicitationProperty> } }
  ).requestedSchema;
  const content: Record<string, string> = {};
  for (const [id, property] of Object.entries(schema?.properties ?? {})) {
    if (!/^q\d+$/.test(id)) continue;
    content[id] = property.oneOf?.[0]?.const ?? property.enum?.[0] ?? "1";
  }
  return { result: { action: "accept", content } };
}

export function autoAnswer(message: InboundMessage) {
  if (ELICITATION_METHODS.has(message.method)) return answerElicitation(message.params);
  if (message.method !== "session/request_permission") return undefined;
  const params = message.params as PermissionParams;
  const options = params.options ?? [];
  if (isQuestion(params)) {
    const first = options[0];
    return first ? selectedReply(first.optionId) : undefined;
  }
  const allowOnce =
    options.find((o) => o.kind === "allow_once") ??
    options.find((o) => /^allow(_once|-once)?$/.test(o.optionId));
  return allowOnce ? selectedReply(allowOnce.optionId) : undefined;
}

export function permissionRequests(client: AcpClient): InboundMessage[] {
  return client.inbound.filter((m) => m.method === "session/request_permission");
}

/** Count of each `session/update` kind, for compact evidence. */
export function updateKinds(messages: ReadonlyArray<InboundMessage>): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const m of messages) {
    const kind =
      (m.params as { update?: { sessionUpdate?: string } }).update?.sessionUpdate ?? m.method;
    counts[kind] = (counts[kind] ?? 0) + 1;
  }
  return counts;
}

/** Strip long text so evidence stays readable; keeps every key. */
export function bound(value: unknown, maxString = 400, depth = 0): unknown {
  if (typeof value === "string")
    return value.length > maxString ? `${value.slice(0, maxString)}…(${value.length})` : value;
  if (Array.isArray(value)) {
    const items = value.slice(0, 40).map((v) => bound(v, maxString, depth + 1));
    return value.length > 40 ? [...items, `…(${value.length} items)`] : items;
  }
  if (value && typeof value === "object" && depth < 12) {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, bound(v, maxString, depth + 1)]),
    );
  }
  return value;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Resolve once `predicate` holds, polling the inbound log; false on timeout. */
export async function waitFor(predicate: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    if (predicate()) return true;
    await sleep(100);
  }
  return predicate();
}

export function promptText(sessionId: string, text: string) {
  return { sessionId, prompt: [{ type: "text", text }] };
}

/** Concatenated agent text from a list of updates. */
export function agentText(messages: ReadonlyArray<InboundMessage>): string {
  return messages
    .map(
      (m) =>
        (m.params as { update?: { sessionUpdate?: string; content?: { text?: string } } }).update,
    )
    .filter((u) => u?.sessionUpdate === "agent_message_chunk")
    .map((u) => u?.content?.text ?? "")
    .join("");
}
