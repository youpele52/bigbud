import { EventId, ThreadId } from "@bigbud/contracts/core/baseSchemas";
import { describe, expect, it } from "vitest";

import { acpSubagentStatus, makeAcpSubagentEvent } from "./AcpSubagents.events.ts";
import { ACP_SUBAGENTS_MAX, makeAcpSubagentRegistry } from "./AcpSubagents.ts";
import {
  CHILD,
  PARENT,
  agentText,
  announceChild,
  childIdleCancelled,
  childIdleEndTurn,
  childIdleError,
  childRunning,
  childToolCall,
  subagentUpdate,
} from "./AcpSubagents.test.helpers.ts";

const AT = "2026-12-23T00:00:00.000Z";

function accept(
  registry: ReturnType<typeof makeAcpSubagentRegistry>,
  notification = announceChild,
) {
  const result = registry.applySubagentUpdate(notification.sessionId, PARENT, notification.update);
  if (result._tag !== "Accepted") throw new Error(result.reason);
  return result.subagent;
}

/** The providerSubagent payload the Subagents card receives for a snapshot. */
function payloadOf(subagent: Parameters<typeof makeAcpSubagentEvent>[0]["subagent"]) {
  const event = makeAcpSubagentEvent({
    stamp: { eventId: EventId.make("evt-1"), createdAt: AT },
    provider: "devin",
    threadId: ThreadId.make("thread-1"),
    sessionEpoch: 3,
    turnId: undefined,
    subagent,
    rawPayload: {},
  });
  if (event.type !== "task.updated") throw new Error(event.type);
  return event.payload;
}

describe("ACP subagent registry (spec examples)", () => {
  it("learns a child from its announcement on the parent", () => {
    const registry = makeAcpSubagentRegistry();
    const child = accept(registry);
    expect(child).toMatchObject({
      sessionId: CHILD,
      parentSessionId: PARENT,
      depth: 1,
      title: "Explore auth module",
      description: "Find where sessions are validated",
      cancellable: true,
    });
    expect(registry.route(CHILD, PARENT)).toMatchObject({ _tag: "Child" });
    expect(registry.route(PARENT, PARENT)).toEqual({ _tag: "Root" });
    expect(registry.route("sess_other", PARENT)).toEqual({ _tag: "Unknown" });
    expect(payloadOf(child)).toMatchObject({
      kind: "providerSubagent",
      nativeId: CHILD,
      status: "inProgress",
      subject: "Explore auth module",
      depth: 1,
      taskId: `devin:thread-1:3:${CHILD}`,
    });
  });

  it("folds a child's tool call into recent steps, never into parent output", () => {
    const registry = makeAcpSubagentRegistry();
    accept(registry);
    const started = registry.applyChildUpdate(childToolCall("pending"), AT);
    // Named by the shared tool presentation, as the parent's own tool rows are.
    expect(started?.lastToolName).toBe("Read file");
    expect(started?.recentSteps).toEqual([
      { id: "call_001", toolName: "Read file", status: "running", at: AT },
    ]);
    // Text alone is kept for the next snapshot rather than emitted per chunk.
    expect(registry.applyChildUpdate(agentText(CHILD, "Sessions are checked in "), AT)).toBe(
      undefined,
    );
    const done = registry.applyChildUpdate(childToolCall("completed"), AT);
    expect(done?.recentSteps?.[0]?.status).toBe("completed");
    expect(done?.text).toBe("Sessions are checked in ");
    // Unknown sessions are never folded.
    expect(registry.applyChildUpdate(childToolCall("pending", "sess_other"), AT)).toBeUndefined();
  });

  it("maps idle end_turn, error and cancelled to completed, failed and stopped", () => {
    const registry = makeAcpSubagentRegistry();
    accept(registry);
    registry.applyChildUpdate(agentText(CHILD, "Found it in session.ts"), AT);
    const completed = payloadOf(accept(registry, childIdleEndTurn));
    expect(completed).toMatchObject({
      status: "completed",
      resultSummary: "Found it in session.ts",
      endedAt: AT,
    });
    expect(completed.progressSummary).toBeUndefined();
    expect(payloadOf(accept(registry, childIdleError))).toMatchObject({
      status: "failed",
      terminalReason: "error",
    });
    expect(payloadOf(accept(registry, childIdleCancelled))).toMatchObject({
      status: "stopped",
      terminalReason: "cancelled",
    });
    // Idle does not end the association: new work reopens it with a fresh reply.
    const reopened = accept(registry, childRunning);
    expect(acpSubagentStatus(reopened).status).toBe("inProgress");
    expect(reopened.text).toBeUndefined();
    expect(registry.live().map((child) => child.sessionId)).toEqual([CHILD]);
  });

  it("shows a failed run's error message until a newer state replaces it", () => {
    const registry = makeAcpSubagentRegistry();
    accept(registry);
    const fail = subagentUpdate({
      sessionId: CHILD,
      state: {
        state: "idle",
        stopReason: "error",
        error: { code: -32603, message: "Model quota exceeded" },
      },
    });
    expect(payloadOf(accept(registry, fail))).toMatchObject({
      status: "failed",
      terminalReason: "Model quota exceeded",
    });
    expect(payloadOf(accept(registry, childIdleError))).toMatchObject({ terminalReason: "error" });
  });

  it("patches fields: omitted keeps, null clears, capabilities replace whole", () => {
    const registry = makeAcpSubagentRegistry();
    accept(registry);
    const kept = accept(registry, subagentUpdate({ sessionId: CHILD, description: null }));
    expect(kept.title).toBe("Explore auth module");
    expect(kept.description).toBeUndefined();
    expect(kept.cancellable).toBe(true);
    expect(
      accept(registry, subagentUpdate({ sessionId: CHILD, capabilities: {} })).cancellable,
    ).toBe(false);
  });

  it("nests children under known children and refuses moves, cycles and unknown parents", () => {
    const registry = makeAcpSubagentRegistry();
    accept(registry);
    const grandchild = accept(registry, subagentUpdate({ sessionId: "sess_grandchild" }, CHILD));
    expect(grandchild).toMatchObject({ parentSessionId: CHILD, depth: 2 });
    expect(payloadOf(grandchild)).toMatchObject({
      depth: 2,
      parentTaskId: `devin:thread-1:3:${CHILD}`,
      subject: "Subagent",
    });
    const reject = (parent: string, sessionId: string) =>
      registry.applySubagentUpdate(parent, PARENT, { sessionUpdate: "subagent_update", sessionId });
    expect(reject(PARENT, "sess_grandchild")._tag).toBe("Rejected");
    expect(reject(CHILD, PARENT)._tag).toBe("Rejected");
    expect(reject("sess_unknown", "sess_x")._tag).toBe("Rejected");
  });

  it(`keeps at most ${ACP_SUBAGENTS_MAX} children, forgetting the oldest idle leaf first`, () => {
    const registry = makeAcpSubagentRegistry();
    for (let index = 0; index < ACP_SUBAGENTS_MAX; index += 1)
      accept(registry, subagentUpdate({ sessionId: `sess_${index}`, state: { state: "running" } }));
    expect(accept.bind(null, registry, subagentUpdate({ sessionId: "sess_extra" }))).toThrow(
      `more than ${ACP_SUBAGENTS_MAX} subagents`,
    );
    accept(registry, subagentUpdate({ sessionId: "sess_3", state: { state: "idle" } }));
    accept(registry, subagentUpdate({ sessionId: "sess_extra" }));
    expect(registry.get("sess_3")).toBeUndefined();
    expect(registry.route("sess_extra", PARENT)._tag).toBe("Child");
  });
});
