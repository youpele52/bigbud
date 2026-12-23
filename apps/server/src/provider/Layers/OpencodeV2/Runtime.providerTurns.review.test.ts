import { expect, it, vi } from "vitest";
import { MessageId } from "@bigbud/contracts/core/baseSchemas";
import { withV2RuntimeFixture, type V2RuntimeHttpFixture } from "./Runtime.fixture.ts";
import { finishedTurnWithChild, modelSelection, ofType } from "./Runtime.providerTurns.fixture.ts";
import { hasV2ProviderTurnWork } from "./Runtime.providerTurns.ts";
import { assertV2RuntimeModeChange } from "./Runtime.subagents.policy.ts";
import { nativeReply, nativeReport } from "./Runtime.subagents.native.fixture.ts";
import type { V2RuntimeSession } from "./Runtime.types.ts";

/** A parent still replying to a late report: no idle marker yet. */
const replying = (partial = nativeReply("msg_partial")) => [
  nativeReport("msg_wake_report", "ses_childLate"),
  partial,
];
const providerTurnId = (session: V2RuntimeSession) =>
  `opencodeV2:${session.native.id}:msg_wake_report` as never;
const running = (http: V2RuntimeHttpFixture, ...ids: string[]) =>
  vi
    .spyOn(http.client.session, "active")
    .mockImplementation(async () =>
      Object.fromEntries(ids.map((id) => [id, { type: "running" as const }])),
    );

it("Stop and inspection accept the provider turn ID, and Stop closes it without an idle marker", async () => {
  await withV2RuntimeFixture(async ({ runtime, http, directory, events }) => {
    const { threadId, session, messages } = await finishedTurnWithChild(
      runtime,
      http,
      directory,
      "stop-provider",
    );
    messages.push(...replying());
    const active = running(http, session.native.id);
    await runtime.reconcile(session);
    const turnId = providerTurnId(session);
    await expect(runtime.inspect(threadId, turnId)).resolves.toMatchObject({ status: "running" });
    active.mockImplementation(async () => ({}));
    await runtime.interrupt(threadId, turnId);
    await runtime.reconcile(session);
    expect(http.calls.some((call) => call.pathname.endsWith("/interrupt"))).toBe(true);
    expect(ofType(events, "turn.completed").find((event) => event.turnId === turnId)).toMatchObject(
      { payload: { state: "interrupted" } },
    );
    expect(session.session.activeTurnId).toBeUndefined();
    await expect(runtime.inspect(threadId, turnId)).resolves.not.toMatchObject({
      status: "missing",
    });
  });
});

it("closes a provider turn whose step was aborted without an idle marker", async () => {
  await withV2RuntimeFixture(async ({ runtime, http, directory, events }) => {
    const { session, messages } = await finishedTurnWithChild(runtime, http, directory, "aborted");
    messages.push(
      ...replying({
        ...nativeReply("msg_partial"),
        finish: "error",
        error: { type: "aborted", message: "synthetic abort" },
      }),
    );
    await runtime.reconcile(session);
    expect(
      ofType(events, "turn.completed").find((event) => event.turnId === providerTurnId(session)),
    ).toMatchObject({ payload: { state: "interrupted" } });
  });
});

it("refuses a send while the parent is still replying, and keeps the provider turn open", async () => {
  await withV2RuntimeFixture(async ({ runtime, http, directory, events }) => {
    const { threadId, session, messages } = await finishedTurnWithChild(
      runtime,
      http,
      directory,
      "send-busy",
    );
    messages.push(...replying());
    await runtime.reconcile(session);
    // The parent wakes between the send's own activity read and the provider turn settle.
    running(http, session.native.id).mockImplementationOnce(async () => ({}));
    const prompts = () => http.calls.filter((call) => call.pathname.endsWith("/prompt")).length;
    const before = prompts();
    await expect(
      runtime.send({
        threadId,
        modelSelection,
        requestMessageId: MessageId.make("send-busy-next"),
        input: "next",
      }),
    ).rejects.toThrow("V2 native execution is already active");
    expect(prompts()).toBe(before);
    expect(
      ofType(events, "turn.completed").some((event) => event.turnId === providerTurnId(session)),
    ).toBe(false);
  });
});

it("does not re-emit a provider turn already recorded as completed after restart", async () => {
  await withV2RuntimeFixture(async ({ runtime, http, directory, events }) => {
    const fixture = await finishedTurnWithChild(runtime, http, directory, "recorded");
    const lease = await runtime.options.manager.acquire(runtime.options.config);
    try {
      await runtime.stop(fixture.threadId);
      fixture.messages.push(...fixture.wake);
      const recorded = vi.fn(async () => true);
      runtime.options = { ...runtime.options, providerTurnCompleted: recorded };
      await runtime.start({ ...fixture.start, resumeCursor: fixture.started.resumeCursor });
      const owner = runtime.get(fixture.threadId);
      await runtime.reconcile(owner);
      const turnId = providerTurnId(owner);
      expect(recorded).toHaveBeenCalledWith(fixture.threadId, turnId);
      expect(events.filter((event) => event.turnId === turnId)).toEqual([]);
      expect(owner.session.activeTurnId).toBeUndefined();
    } finally {
      await lease.release();
    }
  });
});

it("stops counting a child as live once OpenCode no longer runs or queues it", async () => {
  await withV2RuntimeFixture(async ({ runtime, http, directory }) => {
    const { session } = await finishedTurnWithChild(runtime, http, directory, "cancelled-child");
    const active = running(http, "ses_childLate");
    await runtime.reconcile(session);
    expect(() => assertV2RuntimeModeChange(session, "approval-required")).toThrow("still running");
    active.mockImplementation(async () => ({}));
    await runtime.reconcile(session);
    expect(() => assertV2RuntimeModeChange(session, "approval-required")).not.toThrow();
    expect(hasV2ProviderTurnWork(session)).toBe(false);
  });
});
