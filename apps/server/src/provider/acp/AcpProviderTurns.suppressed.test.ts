import { TurnId } from "@bigbud/contracts";
import { describe, expect, it } from "vitest";

import type { AcpProviderTurnContext } from "./AcpProviderTurns.ts";
import { isAcpSuppressedRootOutput } from "./AcpProviderTurns.suppressed.ts";
import type { AcpParsedSessionEvent } from "./AcpRuntimeModel.ts";

const context = () =>
  ({ providerTurnsSuppressed: false, activeTurnId: undefined }) as AcpProviderTurnContext;

const item = (tag: "AssistantItemStarted" | "AssistantItemCompleted", itemId: string) =>
  ({ _tag: tag, itemId }) as AcpParsedSessionEvent;
const tool = (toolCallId: string, status: "inProgress" | "failed") =>
  ({
    _tag: "ToolCallUpdated",
    toolCall: { toolCallId, status, data: {} },
    rawPayload: {},
  }) as AcpParsedSessionEvent;

describe("root output after Stop", () => {
  it("drops new output outside a turn, but lets shown output finish", () => {
    const ctx = context();
    expect(isAcpSuppressedRootOutput(ctx, item("AssistantItemStarted", "shown"))).toBe(false);
    expect(isAcpSuppressedRootOutput(ctx, tool("shown-tool", "inProgress"))).toBe(false);
    ctx.providerTurnsSuppressed = true;
    expect(isAcpSuppressedRootOutput(ctx, item("AssistantItemCompleted", "shown"))).toBe(false);
    expect(isAcpSuppressedRootOutput(ctx, tool("shown-tool", "failed"))).toBe(false);
    expect(isAcpSuppressedRootOutput(ctx, item("AssistantItemStarted", "late"))).toBe(true);
    expect(isAcpSuppressedRootOutput(ctx, tool("late-tool", "inProgress"))).toBe(true);
    // A dropped segment stays dropped when the next user turn closes it.
    ctx.activeTurnId = TurnId.make("next");
    expect(isAcpSuppressedRootOutput(ctx, item("AssistantItemCompleted", "late"))).toBe(true);
    expect(isAcpSuppressedRootOutput(ctx, item("AssistantItemStarted", "next"))).toBe(false);
  });
});
