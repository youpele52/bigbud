/**
 * Root output an agent still sends after Stop, outside any turn: it must not become a message
 * of its own. Shared through `handleAcpSubagentEvent` (Cursor, Devin and Antigravity).
 *
 * What was already shown may still finish: a reply segment or tool call that started in a turn
 * keeps its end, and one dropped here keeps none, even when it ends inside a later turn.
 *
 * @module AcpProviderTurns.suppressed
 */
import type { AcpProviderTurnContext } from "./AcpProviderTurns.ts";
import type { AcpParsedSessionEvent } from "./AcpRuntimeModel.ts";

interface SessionOutput {
  readonly droppedItems: Set<string>;
  readonly shownToolCalls: Set<string>;
}

const outputs = new WeakMap<object, SessionOutput>();

/** True when the event must not be published. Call once for every parsed event, in order. */
export function isAcpSuppressedRootOutput(
  ctx: AcpProviderTurnContext,
  event: AcpParsedSessionEvent,
): boolean {
  const output = outputs.get(ctx) ?? { droppedItems: new Set(), shownToolCalls: new Set() };
  outputs.set(ctx, output);
  const suppressed = ctx.providerTurnsSuppressed === true && ctx.activeTurnId === undefined;
  switch (event._tag) {
    case "AssistantItemStarted":
      if (suppressed) output.droppedItems.add(event.itemId);
      return suppressed;
    case "AssistantItemCompleted":
      return output.droppedItems.delete(event.itemId);
    case "ContentDelta":
    case "PlanUpdated":
      return suppressed;
    case "ToolCallUpdated": {
      const { toolCallId, status } = event.toolCall;
      const ended = status === "completed" || status === "failed";
      if (suppressed && !(ended && output.shownToolCalls.has(toolCallId))) return true;
      if (ended) output.shownToolCalls.delete(toolCallId);
      else output.shownToolCalls.add(toolCallId);
      return false;
    }
    default:
      return false;
  }
}
