/**
 * Grok Build subagents through the Cursor notification fiber and permission handler:
 * `providerSubagentEvent`s, the agent's own turn, child approvals and the legacy CLI.
 */
import { EventId, ThreadId, TurnId, type ProviderRuntimeEvent } from "@bigbud/contracts";
import { Deferred, Effect, Exit, Fiber, Scope } from "effect";
import { describe, expect, it } from "vitest";

import { initialAcpTurnState } from "../../acp/AcpTurnSettlement.ts";
import { cursorAcpSubagentOptions } from "../../acp/CursorAcpSupport.ts";
import {
  grokFrames,
  makeGrokHarness,
  rootSessionOf,
} from "../../acp/GrokBuildAcpExtension.subagents.test.helpers.ts";
import type { CursorSessionContext } from "./Adapter.helpers.ts";
import { forkNotificationFiber } from "./Adapter.startSession.events.ts";
import { makeCursorPermissionHandler } from "./Adapter.startSession.permissions.ts";

const threadId = ThreadId.make("cursor-subagents");

function makeSession(root: string) {
  const harness = makeGrokHarness(root);
  const scope = Effect.runSync(Scope.make());
  const events: Array<ProviderRuntimeEvent> = [];
  let sequence = 0;
  const deps = {
    nativeEventLogger: undefined,
    nowIso: Effect.succeed("2026-12-23T00:00:00.000Z"),
    makeEventStamp: () =>
      Effect.sync(() => ({
        eventId: EventId.make(`event-${(sequence += 1)}`),
        createdAt: "2026-12-23T00:00:00.000Z",
      })),
    offerRuntimeEvent: (event: ProviderRuntimeEvent) => Effect.sync(() => void events.push(event)),
  };
  const ctx: CursorSessionContext = {
    threadId,
    sessionEpoch: 1,
    session: {
      provider: "cursor",
      status: "ready",
      runtimeMode: "approval-required",
      threadId,
      sessionEpoch: 1,
      createdAt: "2026-12-23T00:00:00.000Z",
      updatedAt: "2026-12-23T00:00:00.000Z",
    },
    scope: scope as Scope.Closeable,
    acp: harness.acp,
    notificationFiber: undefined,
    pendingApprovals: new Map(),
    pendingUserInputs: new Map(),
    turns: [],
    lastPlanFingerprint: undefined,
    activeTurnId: undefined,
    ...initialAcpTurnState(),
    stopped: false,
  };
  return { harness, ctx, deps, events, scope };
}

const request = (sessionId: string) => ({
  sessionId,
  toolCall: { toolCallId: "tool-1", title: "Run sleep" },
  options: [{ optionId: "allow-once", name: "Allow", kind: "allow_once" as const }],
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe("Cursor adapter with Grok Build subagents", () => {
  it("shows the child and ends the agent's own reply on turn_completed", async () => {
    const frames = grokFrames("background");
    const { harness, ctx, deps, events, scope } = makeSession(rootSessionOf(frames));
    const fiber = await Effect.runPromise(forkNotificationFiber(deps, ctx, scope));
    // The user's turn: its prompt returns after its own turn_completed.
    const wake = frames.findIndex(
      (frame) =>
        frame.params?.update?.sessionUpdate === "user_message_chunk" &&
        frame.params.sessionId === rootSessionOf(frames),
    );
    ctx.activeTurnId = TurnId.make("user-turn");
    harness.routing.notePromptStarted();
    for (const frame of frames.slice(0, wake)) await harness.feed(frame);
    await settle();
    harness.routing.notePromptReturned();
    ctx.activeTurnId = undefined;
    expect(events.filter((event) => event.type === "turn.completed")).toEqual([]);

    for (const frame of frames.slice(wake)) await harness.feed(frame);
    // Well inside the 3 s quiet time, so only turn_completed can have closed it.
    await settle();
    const turns = events.filter(
      (event) => event.type === "turn.started" || event.type === "turn.completed",
    );
    expect(turns.map((event) => event.type)).toEqual(["turn.started", "turn.completed"]);
    expect(turns[0]?.turnId).toBe(turns[1]?.turnId);
    const reply = events.filter(
      (event) => event.type === "content.delta" && event.turnId === turns[0]?.turnId,
    );
    expect(reply.length).toBeGreaterThan(0);

    const tasks = events.filter((event) => event.type === "task.updated");
    expect(tasks.at(-1)?.payload).toMatchObject({
      kind: "providerSubagent",
      status: "completed",
      subject: "Sleep then reply DONE",
      model: "Grok 4.7 Medium",
      background: true,
      resultSummary: "DONE",
      metrics: { toolUses: 1, durationMs: 24497 },
    });
    await Effect.runPromise(Fiber.interrupt(fiber));
    await Effect.runPromise(Scope.close(scope as Scope.Closeable, Exit.void));
  });

  it("labels a child's approval and cancels one for an unknown session", async () => {
    const frames = grokFrames("cancel");
    const root = rootSessionOf(frames);
    const { harness, ctx, deps, events } = makeSession(root);
    const spawned = frames.find(
      (frame) => frame.params?.update?.sessionUpdate === "subagent_spawned",
    )!;
    await harness.feed(spawned);
    const handler = makeCursorPermissionHandler({
      ...deps,
      provider: "cursor",
      acp: harness.acp,
      threadId,
      sessionEpoch: 1,
      pendingApprovals: ctx.pendingApprovals,
      getContext: () => ctx,
      autoApprove: false,
    });
    await expect(Effect.runPromise(handler(request("elsewhere")))).resolves.toEqual({
      outcome: { outcome: "cancelled" },
    });
    expect(events).toEqual([]);

    const response = Effect.runPromise(handler(request(spawned.params.update.child_session_id)));
    await settle();
    const opened = events.find((event) => event.type === "request.opened");
    expect(opened?.payload).toMatchObject({
      detail: expect.stringContaining("Sleep then reply DONE: "),
    });
    const pending = [...ctx.pendingApprovals.values()][0]!;
    await Effect.runPromise(Deferred.succeed(pending.decision, "accept"));
    await expect(response).resolves.toMatchObject({ outcome: { outcome: "selected" } });
  });

  it("leaves the legacy Cursor CLI's initialize capabilities unchanged", () => {
    const legacy = cursorAcpSubagentOptions("legacy-cursor", { terminal: true });
    expect(JSON.stringify(legacy)).toBe(
      '{"clientCapabilities":{"_meta":{"parameterizedModelPicker":true},"terminal":true}}',
    );
    expect(cursorAcpSubagentOptions("grok-unified", undefined)).toMatchObject({
      clientCapabilities: { subagents: {} },
      vendorSubagents: expect.anything(),
    });
  });
});
