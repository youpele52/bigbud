import { EventId, ThreadId, TurnId } from "@bigbud/contracts/core/baseSchemas.ts";
import { ProviderRuntimeEvent } from "@bigbud/contracts/orchestration/providerRuntime.events.ts";
import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import {
  makeProviderInitiatedTurnStart,
  providerInitiatedTurnStartMethod,
} from "./providerInitiatedTurns.ts";

const base = {
  eventId: EventId.make("event-1"),
  threadId: ThreadId.make("thread-1"),
  turnId: TurnId.make("turn-1"),
  createdAt: "2026-12-23T12:00:00.000Z",
} as const;

describe("makeProviderInitiatedTurnStart", () => {
  it("builds Claude's synthetic turn start shape", () => {
    expect(
      makeProviderInitiatedTurnStart({
        ...base,
        provider: "claudeAgent",
        rawSource: "claude.sdk.message",
        rawMethodNamespace: "claude",
        providerRefs: { providerTurnId: "turn-1" },
      }),
    ).toEqual({
      type: "turn.started",
      eventId: base.eventId,
      provider: "claudeAgent",
      createdAt: base.createdAt,
      threadId: base.threadId,
      turnId: base.turnId,
      payload: {},
      providerRefs: { providerTurnId: "turn-1" },
      raw: { source: "claude.sdk.message", method: "claude/synthetic-turn-start", payload: {} },
    });
  });

  it("names the method after the provider and carries the epoch and payload", () => {
    const event = makeProviderInitiatedTurnStart({
      ...base,
      provider: "pi",
      rawSource: "pi.rpc.event",
      sessionEpoch: 3,
      payload: { model: "sonnet", effort: "high" },
    });
    expect(providerInitiatedTurnStartMethod("pi")).toBe("pi/synthetic-turn-start");
    expect(event.raw?.method).toBe("pi/synthetic-turn-start");
    expect(event.sessionEpoch).toBe(3);
    expect(event.payload).toEqual({ model: "sonnet", effort: "high" });
    expect("providerRefs" in event).toBe(false);
  });

  it("produces events that satisfy the runtime event schema", () => {
    const event = makeProviderInitiatedTurnStart({
      ...base,
      provider: "pi",
      rawSource: "pi.rpc.event",
      sessionEpoch: 0,
    });
    expect(Schema.decodeUnknownSync(ProviderRuntimeEvent)(event)).toEqual(event);
  });
});
