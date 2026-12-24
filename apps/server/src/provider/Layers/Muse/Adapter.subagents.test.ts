import type { ProviderRuntimeEvent } from "@bigbud/contracts";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { makeMuseHostCallbacks } from "./Adapter.startSession.callbacks.ts";
import {
  approvalParams,
  makeMuseTestHost,
  makeMuseTestState,
  startInput,
  threadId,
} from "./Adapter.failures.test.helpers.ts";
import type { MuseNotification } from "./Client.ts";

// Field names and values follow `@muse-code/sdk` 1.4.14 `msp.d.ts` (Item, SubagentResult).
const subagentItem = (method: string, item: Record<string, unknown> = {}): MuseNotification => ({
  method,
  params: {
    item: {
      itemId: "item-sub-1",
      kind: "subagent",
      turnId: "turn-parent",
      status: "inProgress",
      revision: 1,
      subagentId: "subagent-7",
      childSessionId: "child-session",
      role: "explorer",
      objective: "Find where auth tokens are refreshed",
      fallbackText: "Explore auth module",
      depth: 1,
      ...item,
    },
  },
});

async function harness() {
  const state = makeMuseTestState();
  const events: Array<ProviderRuntimeEvent> = [];
  const callbacks = makeMuseHostCallbacks({
    threadId,
    admissions: undefined,
    getState: () => state,
    emit: (event) => events.push(event),
  });
  await callbacks.activate();
  return { state, events, callbacks };
}

const tasks = (events: ReadonlyArray<ProviderRuntimeEvent>) =>
  events.flatMap((event) => (event.type === "task.updated" ? [event] : []));

describe("Muse subagent items", () => {
  it("maps a subagent item's lifecycle to providerSubagent rows, never assistant text", async () => {
    const { events, callbacks } = await harness();
    callbacks.onNotification(subagentItem("item/started"));
    callbacks.onNotification({
      method: "item/delta",
      params: { itemId: "item-sub-1", field: "text", delta: "child chatter" },
    });
    callbacks.onNotification(
      subagentItem("item/completed", {
        status: "completed",
        revision: 3,
        durationMs: 4200,
        usage: { inputTokens: 1200, outputTokens: 300, cachedTokens: 0 },
        result: {
          summary: "Tokens refresh in auth/session.ts",
          artifactRefs: [],
          evidenceRefs: [],
        },
      }),
    );
    expect(events.some((event) => event.type === "content.delta")).toBe(false);
    expect(events.some((event) => event.type.startsWith("item."))).toBe(false);
    const [started, completed] = tasks(events);
    expect(started).toMatchObject({
      provider: "muse",
      sessionEpoch: 3,
      turnId: "turn-parent",
      payload: {
        kind: "providerSubagent",
        taskId: `muse:${threadId}:3:item-sub-1`,
        nativeId: "item-sub-1",
        status: "inProgress",
        activityFresh: true,
        subject: "Explore auth module",
        subagentType: "explorer",
        prompt: "Find where auth tokens are refreshed",
        depth: 1,
        freshness: { sessionEpoch: "3", providerRevision: 1, observedOrdinal: 1 },
      },
    });
    expect(started?.payload).not.toHaveProperty("endedAt");
    expect(completed?.payload).toMatchObject({
      status: "completed",
      activityFresh: false,
      resultSummary: "Tokens refresh in auth/session.ts",
      metrics: { totalTokens: 1500, durationMs: 4200 },
      endedAt: expect.any(String),
    });
    expect(completed?.payload).not.toHaveProperty("terminalReason");
  });

  it.each([
    ["cancelled", "stopped", "Stopped by owner"],
    ["failed", "failed", "Stopped by owner"],
    ["timedOut", "failed", "Stopped by owner"],
  ])("maps terminal status %s to %s with its reason", async (native, status, reason) => {
    const { events, callbacks } = await harness();
    callbacks.onNotification(
      subagentItem("item/completed", { status: native, revision: 2, failureReason: reason }),
    );
    expect(tasks(events)[0]?.payload).toMatchObject({ status, terminalReason: reason });
  });

  it("never shows an unknown terminal status or a malformed item as success", async () => {
    const { events, callbacks } = await harness();
    callbacks.onNotification(subagentItem("item/completed", { status: "abandoned", revision: 2 }));
    expect(tasks(events)[0]?.payload).toMatchObject({
      status: "failed",
      terminalReason: "abandoned",
    });
    events.length = 0;
    callbacks.onNotification(subagentItem("item/updated", { revision: 0 }));
    expect(events).toEqual([]);
  });

  it("ignores an older revision of an item it already applied", async () => {
    const { events, callbacks } = await harness();
    callbacks.onNotification(subagentItem("item/updated", { revision: 4 }));
    callbacks.onNotification(subagentItem("item/updated", { revision: 2, status: "completed" }));
    expect(tasks(events).map((event) => event.payload.status)).toEqual(["inProgress"]);
  });
});

describe("Muse child approvals", () => {
  it("shows a subagentOrigin approval in the parent's turn, labelled with the subagent", async () => {
    const { state, events, callbacks } = await harness();
    callbacks.onNotification({ method: "turn/started", params: { turnId: "turn-parent" } });
    callbacks.onNotification(subagentItem("item/started"));
    await callbacks.onServerRequest({
      method: "approval/request",
      params: {
        ...approvalParams(),
        turnId: "turn-child",
        subagentOrigin: {
          childRunId: "run-1",
          childSessionId: "child-session",
          subagentId: "subagent-7",
        },
      },
    });
    expect(events.at(-1)).toMatchObject({
      type: "request.opened",
      turnId: "turn-parent",
      payload: { detail: "Explore auth module: ls" },
    });
    expect(state.pendingApprovals.get("approval:0")).toMatchObject({
      sessionId: "native",
      turnId: "turn-parent",
    });
  });

  it("keeps a parent-own approval exactly as before", async () => {
    const { events, callbacks } = await harness();
    await callbacks.onServerRequest({ method: "approval/request", params: approvalParams() });
    expect(events.at(-1)).toMatchObject({
      type: "request.opened",
      turnId: "turn",
      payload: { detail: "ls" },
    });
  });
});

describe("Muse subagent Stop", () => {
  it("stops a running subagent with subagent/stop and refuses one that is not running", async () => {
    const host = makeMuseTestHost();
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* host.adapter();
        expect(adapter.capabilities.subagents).toMatchObject({ support: "native", stop: true });
        yield* adapter.startSession(startInput);
        host.emit(subagentItem("item/started"));
        yield* adapter.stopSubagent!(threadId, "item-sub-1");
        const stop = host.calls.find((call) => call.method === "subagent/stop");
        expect(stop?.params).toMatchObject({
          sessionId: host.sessionId(),
          subagentId: "subagent-7",
        });
        expect(typeof stop?.params.commandId).toBe("string");

        host.emit(subagentItem("item/completed", { status: "cancelled", revision: 2 }));
        const error = yield* Effect.flip(adapter.stopSubagent!(threadId, "item-sub-1"));
        expect(String(error.message)).toContain("not running");
        expect(host.calls.filter((call) => call.method === "subagent/stop")).toHaveLength(1);
      }),
    );
  });

  it("says why a running subagent with no subagentId cannot be stopped", async () => {
    const host = makeMuseTestHost();
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* host.adapter();
        yield* adapter.startSession(startInput);
        host.emit(subagentItem("item/started", { subagentId: undefined }));
        const error = yield* Effect.flip(adapter.stopSubagent!(threadId, "item-sub-1"));
        expect(String(error.message)).toContain("reported no ID");
        expect(host.calls.some((call) => call.method === "subagent/stop")).toBe(false);
      }),
    );
  });

  it("refuses an acknowledgement that does not confirm the command", async () => {
    const host = makeMuseTestHost();
    await Effect.runPromise(
      Effect.gen(function* () {
        const adapter = yield* host.adapter();
        yield* adapter.startSession(startInput);
        host.emit(subagentItem("item/started"));
        host.transport.command = async () => ({ commandId: "other", status: "accepted" });
        const error = yield* Effect.flip(adapter.stopSubagent!(threadId, "item-sub-1"));
        expect(String(error.message)).toContain("did not confirm");
      }),
    );
  });
});
