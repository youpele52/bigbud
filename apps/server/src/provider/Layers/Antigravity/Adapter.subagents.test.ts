/**
 * Antigravity ACP subagents (plan Phase 4), from the ACP v1 spec examples. With subagent data,
 * children become providerSubagent rows even while no turn runs and their requests are shown
 * under their name; without it (agy merging subagent work into the parent) bigbud shows only
 * what agy reports and invents no subagent entries.
 */
import type { ApprovalRequestId } from "@bigbud/contracts";
import { Deferred, Effect, Exit, Scope } from "effect";
import { describe, expect, it } from "vitest";

import { noteAcpOutOfTurnActivity } from "../../acp/AcpProviderTurns.ts";
import type { PendingApproval, PendingUserInput } from "../../acp/acpPendingRequests.ts";
import { routeAcpRequest } from "../../acp/AcpSubagents.adapter.ts";
import { makeSubagentRuntimeHarness } from "../../acp/AcpSubagents.runtime.test.helpers.ts";
import {
  CHILD,
  PARENT,
  agentText,
  announceChild,
  childToolCall,
  permissionRequest,
} from "../../acp/AcpSubagents.test.helpers.ts";
import { makeAntigravityPermissionHandler } from "./Adapter.permissions.ts";
import { makeAntigravityElicitationHandler } from "./Adapter.questions.ts";
import { handleAntigravitySessionEvent } from "./Adapter.startSession.events.ts";
import { AGY_THREAD, makeAgyContext, recordEvents } from "./Adapter.test.helpers.ts";

const FORM = {
  mode: "form",
  message: "The agent has a question.",
  requestedSchema: {
    type: "object",
    properties: {
      q1: { type: "string", title: "Proceed?", oneOf: [{ const: "1", title: "yes" }] },
    },
  },
};

function setup() {
  const harness = makeSubagentRuntimeHarness();
  const ctx = makeAgyContext(harness.acp);
  const recorder = recordEvents();
  /** Applies the parsed events the runtime queued, as the notification fiber would. */
  const drain = async () => {
    for (const event of harness.takeQueued())
      await Effect.runPromise(handleAntigravitySessionEvent(recorder, ctx, event));
  };
  const pendingApprovals = new Map<ApprovalRequestId, PendingApproval>();
  const pendingUserInputs = new Map<ApprovalRequestId, PendingUserInput>();
  const deps = {
    ...recorder,
    threadId: AGY_THREAD,
    sessionEpoch: 0,
    pendingApprovals,
    pendingUserInputs,
    getActiveTurnId: () => ctx.activeTurnId,
    routeRequest: (params: unknown) => routeAcpRequest(harness.acp, params),
    openProviderTurn: () =>
      harness.acp.subagents?.isOutOfTurn()
        ? noteAcpOutOfTurnActivity({ ...recorder, provider: "antigravity" }, ctx)
        : Effect.succeed(undefined),
    runtimeMode: "approval-required" as const,
    roots: { cwd: "/tmp/agy-project" },
    acp: { takeRawPermissionRequest: () => Effect.succeed(undefined) },
  };
  const close = () => Effect.runPromise(Scope.close(ctx.scope as Scope.Closeable, Exit.void));
  return { ...harness, ...recorder, ctx, deps, drain, pendingApprovals, pendingUserInputs, close };
}

describe("Antigravity ACP subagents", () => {
  it("publishes providerSubagent rows while no turn runs, never child text", async () => {
    const h = setup();
    await h.sendSubagent(announceChild);
    await h.send(childToolCall("pending"));
    await h.send(agentText(CHILD, "child-only text"));
    await h.drain();
    expect(h.types()).toEqual(["task.updated", "task.updated"]);
    expect(h.events[1]).toMatchObject({
      provider: "antigravity",
      payload: { kind: "providerSubagent", nativeId: CHILD, lastToolName: "Read file" },
    });
    expect(h.ctx.idleUpdateCount).toBe(0);
    await h.close();
  });

  it("without subagent data, merged parent activity is shown as reported, never invented", async () => {
    const h = setup();
    // Before any prompt (resume replay): dropped exactly as before.
    await h.send(agentText(PARENT, "merged subagent progress"));
    await h.drain();
    expect(h.events).toEqual([]);
    expect(h.ctx.idleUpdateCount).toBeGreaterThan(0);
    // After the prompt returned: the agent's own reply, in its own turn, with no task rows.
    h.routing.notePromptStarted();
    h.routing.notePromptReturned();
    await h.send(agentText(PARENT, "the browser subagent finished"));
    await h.drain();
    const turnId = h.events[0]?.turnId;
    expect(h.events[0]).toMatchObject({
      type: "turn.started",
      raw: { method: "antigravity/synthetic-turn-start" },
    });
    expect(h.events.at(-1)).toMatchObject({ type: "content.delta", turnId });
    expect(h.types()).not.toContain("task.updated");
    await h.close();
  });

  it("routes requests by session: child with no turn shown, stranger and idle root cancelled", async () => {
    const h = setup();
    await h.sendSubagent(announceChild);
    const handle = makeAntigravityPermissionHandler(h.deps);
    const cancelled = { outcome: { outcome: "cancelled" } };
    expect(await Effect.runPromise(handle(permissionRequest("sess_stranger")))).toEqual(cancelled);
    // A root request with no turn, before any prompt returned: cancelled as before.
    expect(await Effect.runPromise(handle(permissionRequest(PARENT)))).toEqual(cancelled);
    expect(h.events).toEqual([]);

    const reply = Effect.runPromise(handle(permissionRequest(CHILD)));
    await expect.poll(() => h.pendingApprovals.size).toBe(1);
    expect(h.events[0]).toMatchObject({ type: "request.opened" });
    expect((h.events[0]?.payload as { detail?: string } | undefined)?.detail).toMatch(
      /^Explore auth module: /,
    );
    await Effect.runPromise(
      Deferred.succeed([...h.pendingApprovals.values()][0]!.decision, "accept"),
    );
    expect(await reply).toMatchObject({ outcome: { outcome: "selected" } });

    const question = Effect.runPromise(
      makeAntigravityElicitationHandler(h.deps)({ ...FORM, sessionId: CHILD }),
    );
    await expect.poll(() => h.pendingUserInputs.size).toBe(1);
    const asked = h.events.find((event) => event.type === "user-input.requested");
    expect(asked).toMatchObject({
      payload: { questions: [{ header: expect.stringMatching(/^Explore auth module: /) }] },
    });
    await Effect.runPromise(Deferred.succeed([...h.pendingUserInputs.values()][0]!.answers, {}));
    await question;
    await h.close();
  });
});
