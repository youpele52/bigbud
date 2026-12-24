import { expect, it } from "vitest";
import { MessageId } from "@bigbud/contracts/core/baseSchemas";
import { withV2RuntimeFixture } from "./Runtime.fixture.ts";
import { finishedTurnWithChild, modelSelection, ofType } from "./Runtime.providerTurns.fixture.ts";
import { nativeIdle, nativeReply, nativeReport } from "./Runtime.subagents.native.fixture.ts";

it("shows the parent's own reply after a report once, as its own provider-initiated turn", async () => {
  await withV2RuntimeFixture(async ({ runtime, http, directory, events }) => {
    const { session, messages, wake } = await finishedTurnWithChild(
      runtime,
      http,
      directory,
      "own",
    );
    const userTurn = session.row!.turnId;
    messages.push(...wake);
    await runtime.reconcile(session);
    await runtime.reconcile(session);
    const turnId = `opencodeV2:${session.native.id}:msg_wake_report`;
    const started = ofType(events, "turn.started").filter((event) => event.turnId === turnId);
    expect(started).toHaveLength(1);
    expect(started[0]?.raw).toMatchObject({
      source: "opencodeV2.client.reconciliation",
      method: "opencodeV2/synthetic-turn-start",
    });
    const replies = ofType(events, "item.completed").filter(
      (event) => event.payload.itemType === "assistant_message" && event.itemId === "msg_own_reply",
    );
    expect(replies).toHaveLength(1);
    expect(replies[0]?.turnId).toBe(turnId);
    expect(replies[0]?.payload.detail).toBe("parent reply after the report");
    const completed = ofType(events, "turn.completed");
    expect(completed.map((event) => event.turnId)).toEqual([userTurn, turnId]);
    expect(completed[1]?.payload.state).toBe("completed");
    expect(session.session.activeTurnId).toBeUndefined();
    expect(session.row?.turnId).toBe(userTurn);
  });
});

it("keeps the provider-initiated turn open until the parent's idle marker", async () => {
  await withV2RuntimeFixture(async ({ runtime, http, directory, events }) => {
    const { session, messages } = await finishedTurnWithChild(runtime, http, directory, "open");
    messages.push(nativeReport("msg_wake_report", "ses_childLate"), nativeReply("msg_partial"));
    await runtime.reconcile(session);
    const turnId = `opencodeV2:${session.native.id}:msg_wake_report`;
    expect(session.session).toMatchObject({ status: "running", activeTurnId: turnId });
    expect(ofType(events, "turn.completed").some((event) => event.turnId === turnId)).toBe(false);
    messages.push(nativeIdle("msg_late_idle", "interrupted"));
    await runtime.reconcile(session);
    expect(ofType(events, "turn.completed").find((event) => event.turnId === turnId)).toMatchObject(
      { payload: { state: "interrupted" } },
    );
    expect(session.session.activeTurnId).toBeUndefined();
  });
});

it("rebuilds a reply that finished while bigbud was down after restart, with stable IDs", async () => {
  await withV2RuntimeFixture(async ({ runtime, http, directory, events }) => {
    const fixture = await finishedTurnWithChild(runtime, http, directory, "restart");
    const lease = await runtime.options.manager.acquire(runtime.options.config);
    try {
      await runtime.stop(fixture.threadId);
      fixture.messages.push(...fixture.wake);
      await runtime.start({ ...fixture.start, resumeCursor: fixture.started.resumeCursor });
      const owner = runtime.get(fixture.threadId);
      await runtime.reconcile(owner);
      const turnId = `opencodeV2:${owner.native.id}:msg_wake_report`;
      expect(
        ofType(events, "turn.started").filter((event) => event.turnId === turnId),
      ).toHaveLength(1);
      const replies = ofType(events, "item.completed").filter(
        (event) => event.itemId === "msg_own_reply",
      );
      expect(replies).toHaveLength(1);
      expect(replies[0]?.eventId).toBe(`opencode-v2-final:${turnId}:msg_own_reply`);
      expect(
        ofType(events, "turn.completed").filter((event) => event.turnId === turnId),
      ).toHaveLength(1);
    } finally {
      await lease.release();
    }
  });
});

it("fails closed on a report from an unknown child and shows no new turn", async () => {
  await withV2RuntimeFixture(async ({ runtime, http, directory, events }) => {
    const { session, messages } = await finishedTurnWithChild(runtime, http, directory, "unknown");
    messages.push(nativeReport("msg_foreign", "ses_foreign"), nativeReply("r"), nativeIdle("i"));
    await runtime.reconcile(session);
    expect(
      ofType(events, "turn.started").some((event) => event.turnId?.includes("msg_foreign")),
    ).toBe(false);
    expect(session.session.status).toBe("error");
    expect(session.session.lastError).toContain("provider-initiated reply");
  });
});

it("closes an open provider-initiated turn as completed before the user's next turn", async () => {
  await withV2RuntimeFixture(async ({ runtime, http, directory, events }) => {
    const { threadId, session, messages } = await finishedTurnWithChild(
      runtime,
      http,
      directory,
      "send-closes",
    );
    messages.push(nativeReport("msg_wake_report", "ses_childLate"), nativeReply("msg_partial"));
    await runtime.reconcile(session);
    const turnId = `opencodeV2:${session.native.id}:msg_wake_report`;
    http.autoComplete = true;
    await runtime.send({
      threadId,
      modelSelection,
      requestMessageId: MessageId.make("send-closes-next"),
      input: "next",
    });
    const closed = events.findIndex(
      (event) => event.type === "turn.completed" && event.turnId === turnId,
    );
    const next = events.findIndex(
      (event) => event.type === "turn.started" && event.turnId === session.row?.turnId,
    );
    expect(closed).toBeGreaterThan(-1);
    expect(events[closed]).toMatchObject({ payload: { state: "completed" } });
    expect(next).toBeGreaterThan(closed);
  });
});
