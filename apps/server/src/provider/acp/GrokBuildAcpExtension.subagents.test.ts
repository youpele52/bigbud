/** Grok Build frames to `providerSubagentEvent` snapshots, cancel and resume listing. */
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import {
  grokFinishedPatch,
  restoreGrokRunningSubagents,
} from "./GrokBuildAcpExtension.subagents.ts";
import {
  grokFrames,
  makeGrokHarness,
  rootSessionOf,
  type GrokFrame,
} from "./GrokBuildAcpExtension.subagents.test.helpers.ts";
import type { AcpParsedSessionEvent } from "./AcpRuntimeModel.ts";

const snapshots = (events: ReadonlyArray<AcpParsedSessionEvent>) =>
  events.flatMap((event) => (event._tag === "SubagentUpdated" ? [event.subagent] : []));

const parentText = (events: ReadonlyArray<AcpParsedSessionEvent>) =>
  events.flatMap((event) => (event._tag === "ContentDelta" ? [event.text] : [])).join("");

const frame = (params: unknown): GrokFrame => ({
  method: "_x.ai/session_notification",
  params,
});

async function replay(name: "foreground" | "background" | "cancel") {
  const frames = grokFrames(name);
  const harness = makeGrokHarness(rootSessionOf(frames));
  harness.routing.notePromptStarted();
  for (const frame of frames) await harness.feed(frame);
  return harness.takeQueued();
}

const spawnedFrame = grokFrames("cancel").find(
  (frame) => frame.params?.update?.sessionUpdate === "subagent_spawned",
)!;
const root = spawnedFrame.params.sessionId as string;
const child = spawnedFrame.params.update.child_session_id as string;

async function running(reply: (method: string) => unknown) {
  const harness = makeGrokHarness(root, { reply });
  await harness.feed(spawnedFrame);
  harness.takeQueued();
  return harness;
}

describe("Grok Build subagent frames", () => {
  it("maps a foreground child and keeps its output out of the parent's reply", async () => {
    const events = await replay("foreground");
    const last = snapshots(events).at(-1)!;
    expect(last).toMatchObject({
      title: "Reply PONG only",
      model: "Grok 4.7 Medium",
      subagentType: "general-purpose",
      state: "idle",
      stopReason: "end_turn",
      text: "PONG",
      metrics: { toolUses: 0, durationMs: 1773 },
    });
    expect(last.prompt).toContain("Reply with the single word PONG");
    expect(last.background).toBeUndefined();
    const sources = events.flatMap((event) =>
      event._tag === "ContentDelta" ? [(event.rawPayload as { sessionId: string }).sessionId] : [],
    );
    expect(sources.length).toBeGreaterThan(0);
    expect(sources).not.toContain(last.sessionId);
  });

  it("marks a background child and drops the system notification chunk", async () => {
    const events = await replay("background");
    expect(snapshots(events).at(-1)).toMatchObject({
      background: true,
      state: "idle",
      stopReason: "end_turn",
      text: "DONE",
    });
    expect(parentText(events)).not.toContain("system_notification");
  });

  it("maps a cancelled child as stopped", async () => {
    const events = await replay("cancel");
    expect(snapshots(events).at(-1)).toMatchObject({
      state: "idle",
      stopReason: "cancelled",
      errorMessage: "Subagent was cancelled",
    });
  });

  it("never treats an unknown or missing status as success", () => {
    for (const update of [{ status: "exploded" }, {}, { error: "boom" }])
      expect(grokFinishedPatch(update).state).toMatchObject({ stopReason: "error" });
    expect(grokFinishedPatch({ status: "failed", error: "boom" }).state).toMatchObject({
      errorMessage: "boom",
    });
  });

  it("ignores unknown kinds, malformed frames, other sessions and disabled hosts", async () => {
    const harness = makeGrokHarness(root);
    await harness.feed(frame({ sessionId: root, update: { sessionUpdate: "response_completed" } }));
    await harness.feed(frame({ sessionId: root }));
    await harness.feed(frame("nonsense"));
    await harness.feed(frame({ ...spawnedFrame.params, sessionId: "elsewhere" }));
    expect(harness.takeQueued()).toEqual([]);
    const legacy = makeGrokHarness(root, { enabled: false });
    await legacy.feed(spawnedFrame);
    expect(legacy.takeQueued()).toEqual([]);
  });

  it("queues a turn end only when no prompt is waiting on it", async () => {
    const harness = makeGrokHarness(root);
    const completed = grokFrames("cancel").at(-1)!;
    harness.routing.notePromptStarted();
    await harness.feed(completed);
    expect(harness.takeQueued()).toEqual([]);
    harness.routing.notePromptReturned();
    await harness.feed(completed);
    expect(harness.takeQueued()).toEqual([{ _tag: "AgentTurnCompleted", state: "completed" }]);
  });
});

describe("Grok Build subagent cancel and listing", () => {
  const cancel = async (reply: unknown) => {
    const harness = await running(() => reply);
    const result = await Effect.runPromise(harness.routing.subagents.cancelLive());
    return { harness, result, after: snapshots(harness.takeQueued()) };
  };

  it("sends _x.ai/subagent/cancel with the root session", async () => {
    const captured = grokFrames("cancel").find((frame) => frame.result?.result?.cancelled)!;
    const { harness, result } = await cancel(captured.result);
    expect(harness.requests).toEqual([
      { method: "_x.ai/subagent/cancel", payload: { sessionId: root, subagentId: child } },
    ]);
    expect(result.cancelled.map((entry) => entry.sessionId)).toEqual([child]);
  });

  it.each(["not_found", "already_exited"])("counts %s as ended, shown as stopped", async (kind) => {
    const { result, after } = await cancel({
      result: { cancelled: false, outcome: { kind } },
    });
    expect(result.unconfirmed).toEqual([]);
    expect(after.at(-1)).toMatchObject({ state: "idle", stopReason: "cancelled" });
  });

  it.each([
    ["an error", new Error("broken pipe")],
    ["an unknown outcome", { result: { cancelled: false, outcome: { kind: "busy" } } }],
  ])("reports %s as unconfirmed", async (_name, reply) => {
    const { result, after } = await cancel(reply);
    expect(result.unconfirmed.map((entry) => entry.sessionId)).toEqual([child]);
    expect(after).toEqual([]);
  });

  it("registers running children after a resume so Stop can reach them", async () => {
    const listing = grokFrames("cancel").find((frame) => frame.result?.result?.subagents)!;
    const listRoot = listing.result.result.subagents[0].parentSessionId as string;
    const harness = makeGrokHarness(listRoot, { reply: () => listing.result });
    await Effect.runPromise(restoreGrokRunningSubagents(harness.acp, listRoot));
    expect(snapshots(harness.takeQueued())).toMatchObject([
      { title: "Sleep then reply DONE", state: "running", cancellable: true },
    ]);
  });

  it("ignores a failed listing", async () => {
    const harness = makeGrokHarness(root, { reply: () => new Error("no such method") });
    await Effect.runPromise(restoreGrokRunningSubagents(harness.acp, root));
    expect(harness.takeQueued()).toEqual([]);
  });
});
