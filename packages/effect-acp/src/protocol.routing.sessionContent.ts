/**
 * ACP v1.20 lets an agent put `{ type: "session", sessionId }` items in tool-call content for
 * clients that advertised `clientCapabilities.subagents`. The generated v0.11.3 schema does not
 * know that variant and would fail the whole message, closing the connection, so the items are
 * removed from the raw payload before decoding. The child itself is learned from
 * `subagent_update`, so nothing else is lost.
 *
 * See https://agentclientprotocol.com/protocol/v1/tool-calls.
 */
type RawObject = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is RawObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A tool call (or update) without `session` content items; other values are returned as is. */
function stripToolCall(toolCall: unknown): unknown {
  if (!isObject(toolCall) || !Array.isArray(toolCall.content)) return toolCall;
  const content = toolCall.content.filter((item) => !isObject(item) || item.type !== "session");
  return content.length === toolCall.content.length ? toolCall : { ...toolCall, content };
}

/** For `session/update` params: only `tool_call` and `tool_call_update` carry such content. */
export function stripSessionContentFromUpdate(payload: unknown): unknown {
  if (!isObject(payload) || !isObject(payload.update)) return payload;
  const kind = payload.update.sessionUpdate;
  if (kind !== "tool_call" && kind !== "tool_call_update") return payload;
  return { ...payload, update: stripToolCall(payload.update) };
}

/** For `session/request_permission` params, whose `toolCall` is a tool-call update. */
export function stripSessionContentFromPermissionRequest(payload: unknown): unknown {
  if (!isObject(payload) || !("toolCall" in payload)) return payload;
  return { ...payload, toolCall: stripToolCall(payload.toolCall) };
}
