/**
 * Devin ACP subagents (plan Phase 4), from the ACP v1 spec examples: child sessions become
 * providerSubagent rows and never parent output, child approvals are shown in the parent
 * thread under the subagent's name, unknown sessions are refused, and Stop cancels children
 * before the root.
 */
import { EventId, ThreadId, type ProviderRuntimeEvent } from "@bigbud/contracts";
import { Deferred, Effect, Exit, Scope } from "effect";
import { describe, expect, it } from "vitest";

import {
  stopAcpThreadSubagents,
  reportUnconfirmedAcpSubagents,
} from "../../acp/AcpSubagents.adapter.ts";
import { makeSubagentRuntimeHarness } from "../../acp/AcpSubagents.runtime.test.helpers.ts";
import {
  CHILD,
  PARENT,
  agentText,
  announceChild,
  childIdleEndTurn,
  childToolCall,
  permissionRequest,
  subagentUpdate,
} from "../../acp/AcpSubagents.test.helpers.ts";
import { parsePermissionRequest } from "../../acp/AcpRuntimeModel.ts";
import { noteAcpOutOfTurnActivity } from "../../acp/AcpProviderTurns.ts";
import { interruptAcpTurn } from "../../acp/AcpTurnInterrupt.ts";
import { initialAcpTurnState } from "../../acp/AcpTurnSettlement.ts";
import type { DevinSessionContext } from "./Adapter.helpers.ts";
import { makeSendTurnEffect } from "./Adapter.sendTurn.ts";
import { forkNotificationFiber } from "./Adapter.startSession.events.ts";
import { makeDevinPermissionHandler } from "./Adapter.startSession.permissions.ts";

const THREAD_ID = ThreadId.make("thread-devin-subagents");
const NOW = "2026-12-23T00:00:00.000Z";

function setup() {
  const harness = makeSubagentRuntimeHarness();
  const scope = Effect.runSync(Scope.make());
  const events: Array<ProviderRuntimeEvent> = [];
  const deps = {
    provider: "devin" as const,
    nativeEventLogger: undefined,
    nowIso: Effect.succeed(NOW),
    makeEventStamp: () =>
      Effect.succeed({ eventId: EventId.make(crypto.randomUUID()), createdAt: NOW }),
    offerRuntimeEvent: (event: ProviderRuntimeEvent) => Effect.sync(() => void events.push(event)),
  };
  const ctx: DevinSessionContext = {
    threadId: THREAD_ID,
    sessionEpoch: 2,
    session: {
      provider: "devin",
      status: "ready",
      runtimeMode: "approval-required",
      threadId: THREAD_ID,
      sessionEpoch: 2,
      createdAt: NOW,
      updatedAt: NOW,
    },
    autoApprove: false,
    scope,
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
  const close = () => Effect.runPromise(Scope.close(scope, Exit.void));
  return { ...harness, ctx, deps, events, close };
}

describe("Devin ACP subagents", () => {
  it("shows child sessions as providerSubagent rows, never as the parent's reply", async () => {
    const h = setup();
    // Forked into the session scope, which `close` ends.
    Effect.runSync(forkNotificationFiber(h.deps, h.ctx, h.ctx.scope));
    await h.sendSubagent(announceChild);
    await h.send(childToolCall("pending"));
    await h.send(agentText(CHILD, "child-only text"));
    await h.send(agentText("sess_stranger", "stranger text"));
    await h.sendSubagent(childIdleEndTurn);
    await expect.poll(() => h.events.length).toBe(3);
    expect(h.events.map((event) => event.type)).toEqual([
      "task.updated",
      "task.updated",
      "task.updated",
    ]);
    expect(h.events[2]).toMatchObject({
      provider: "devin",
      payload: {
        kind: "providerSubagent",
        nativeId: CHILD,
        status: "completed",
        subject: "Explore auth module",
        lastToolName: "Read file",
        resultSummary: "child-only text",
      },
    });
    expect(JSON.stringify(h.events)).not.toContain("stranger text");
    await h.close();
  });

  it("opens a provider-initiated turn for parent output after the prompt returned", async () => {
    const h = setup();
    // Forked into the session scope, which `close` ends.
    Effect.runSync(forkNotificationFiber(h.deps, h.ctx, h.ctx.scope));
    h.routing.notePromptStarted();
    h.routing.notePromptReturned();
    await h.send(agentText(PARENT, "The explorer finished: sessions live in auth.ts."));
    await expect
      .poll(() => h.events.map((event) => event.type))
      .toEqual(["turn.started", "item.started", "content.delta"]);
    const turnId = h.events[0]?.turnId;
    expect(turnId).toBeDefined();
    expect(h.events[0]).toMatchObject({ raw: { method: "devin/synthetic-turn-start" } });
    expect(h.events[2]).toMatchObject({ type: "content.delta", turnId });
    expect(h.ctx.activeTurnId).toBe(turnId);
    await h.close();
  });

  it("closes the agent's own turn before the user's next turn starts", async () => {
    const h = setup();
    h.routing.notePromptReturned();
    const own = await Effect.runPromise(noteAcpOutOfTurnActivity(h.deps, h.ctx));
    await Effect.runPromise(
      makeSendTurnEffect(
        {
          ...h.deps,
          fileSystem: {} as never,
          attachmentsDir: "/tmp",
          requireSession: () => Effect.succeed(h.ctx),
          turnScope: h.ctx.scope,
        },
        { threadId: THREAD_ID, input: "and the tests?" },
      ),
    );
    // The user's prompt then settles in the background; only the ordering up to it matters.
    const turns = h.events.filter((event) => event.type.startsWith("turn.")).slice(0, 3);
    expect(turns.map((event) => [event.type, event.turnId === own])).toEqual([
      ["turn.started", true],
      ["turn.completed", true],
      ["turn.started", false],
    ]);
    await h.close();
  });

  it("routes permission requests by session: root, labelled child, refused stranger", async () => {
    const h = setup();
    await h.sendSubagent(announceChild);
    const handler = makeDevinPermissionHandler({
      ...h.deps,
      acp: h.acp,
      threadId: THREAD_ID,
      sessionEpoch: 2,
      pendingApprovals: h.ctx.pendingApprovals,
      getContext: () => h.ctx,
      autoApprove: false,
    });
    expect(await Effect.runPromise(handler(permissionRequest("sess_stranger")))).toEqual({
      outcome: { outcome: "cancelled" },
    });
    expect(h.events).toEqual([]);

    const answer = async (sessionId: string) => {
      const reply = Effect.runPromise(handler(permissionRequest(sessionId)));
      await expect.poll(() => h.ctx.pendingApprovals.size).toBe(1);
      const [pending] = h.ctx.pendingApprovals.values();
      await Effect.runPromise(Deferred.succeed(pending!.decision, "accept"));
      return reply;
    };
    expect(await answer(CHILD)).toEqual({
      outcome: { outcome: "selected", optionId: "allow-once" },
    });
    expect(await answer(PARENT)).toEqual({
      outcome: { outcome: "selected", optionId: "allow-once" },
    });
    const opened = h.events.filter((event) => event.type === "request.opened");
    // The root detail is exactly what it was before subagents; the child's names its subagent.
    const rootDetail = parsePermissionRequest(permissionRequest(PARENT)).detail;
    expect(opened.map((event) => (event.payload as { detail?: string }).detail)).toEqual([
      `Explore auth module: ${rootDetail}`,
      rootDetail,
    ]);
    await h.close();
  });

  it("cancels cancellable children before the root on Stop and reports the rest once", async () => {
    const h = setup();
    await h.sendSubagent(announceChild);
    await h.sendSubagent(subagentUpdate({ sessionId: "sess_plain", title: "Docs writer" }));
    const warn = (unconfirmed: Parameters<typeof reportUnconfirmedAcpSubagents>[2]) =>
      reportUnconfirmedAcpSubagents(h.deps, h.ctx, unconfirmed);
    await Effect.runPromise(
      interruptAcpTurn({
        provider: "devin",
        ctx: h.ctx,
        settlePending: () => Effect.void,
        onUnconfirmedSubagents: warn,
      }),
    );
    expect(h.cancels).toEqual([CHILD, "root"]);
    // The Stop sweep's per-thread cascade does not warn again for the same state.
    await Effect.runPromise(
      stopAcpThreadSubagents(h.deps, h.ctx, [
        { nativeId: CHILD, background: true },
        { nativeId: "sess_plain", background: true },
      ]),
    );
    expect(h.cancels).toEqual([CHILD, "root", CHILD]);
    const warnings = h.events.filter((event) => event.type === "runtime.warning");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({
      payload: {
        message: "Stop could not be confirmed for a subagent: Docs writer.",
        detail: { subagentSessionIds: ["sess_plain"] },
      },
    });
    await h.close();
  });
});
