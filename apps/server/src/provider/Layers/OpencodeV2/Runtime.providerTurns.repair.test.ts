import { expect, it, vi } from "vitest";
import { backgroundAssistant, backgroundNotice } from "./Runtime.background.fixture.ts";
import { withV2RuntimeFixture } from "./Runtime.fixture.ts";
import { finishedTurnWithChild, ofType } from "./Runtime.providerTurns.fixture.ts";
import { hasV2ProviderTurnWork } from "./Runtime.providerTurns.ts";
import { requestV2FollowUpRepair } from "./Runtime.repair.ts";
import { shouldPollV2Runtime } from "./Runtime.settlement.ts";
import { nativeIdle, nativeReply, nativeReport } from "./Runtime.subagents.native.fixture.ts";

it("keeps the provider turn open for its background shell and accepts the completion notice", async () => {
  await withV2RuntimeFixture(async ({ runtime, http, directory, events }) => {
    const { session, messages } = await finishedTurnWithChild(runtime, http, directory, "shell");
    messages.push(
      nativeReport("msg_wake_report", "ses_childLate"),
      backgroundAssistant("msg_shell_launch", ["sh_provider"]),
      nativeIdle("msg_waiting_idle"),
    );
    await runtime.reconcile(session);
    const turnId = `opencodeV2:${session.native.id}:msg_wake_report`;
    const completed = () =>
      ofType(events, "turn.completed").filter((event) => event.turnId === turnId);
    expect(session.session).toMatchObject({ status: "running", activeTurnId: turnId });
    expect(completed()).toEqual([]);
    messages.push(
      backgroundNotice("sh_provider"),
      nativeReply("msg_shell_done"),
      nativeIdle("msg_done_idle"),
    );
    await runtime.reconcile(session);
    expect(session.session.lastError).toBeUndefined();
    expect(completed()).toMatchObject([{ payload: { state: "completed" } }]);
    expect(
      ofType(events, "item.completed").find((event) => event.itemId === "msg_shell_done")?.turnId,
    ).toBe(turnId);
  });
});

it("does not mark a child gone when its report lands between the history and activity reads", async () => {
  await withV2RuntimeFixture(async ({ runtime, http, directory, events }) => {
    const { session, messages, wake } = await finishedTurnWithChild(runtime, http, directory, "r");
    const followUp = vi.spyOn(runtime, "scheduleRepair").mockImplementation(() => {});
    vi.spyOn(http.client.session, "active").mockImplementationOnce(async () => {
      messages.push(...wake);
      return {};
    });
    await runtime.reconcile(session);
    expect(hasV2ProviderTurnWork(session)).toBe(true);
    expect(followUp).toHaveBeenCalledWith(session, false);
    await runtime.reconcile(session);
    expect(ofType(events, "item.completed").some((event) => event.itemId === "msg_own_reply")).toBe(
      true,
    );
  });
});

it("keeps a child pending while the parent is active, for the bounded poll to check again", async () => {
  await withV2RuntimeFixture(async ({ runtime, http, directory }) => {
    const { session } = await finishedTurnWithChild(runtime, http, directory, "busy-parent");
    vi.spyOn(http.client.session, "active").mockResolvedValue({
      [session.native.id]: { type: "running" },
    });
    await runtime.reconcile(session);
    expect(hasV2ProviderTurnWork(session)).toBe(true);
    await vi.waitFor(() => expect(session.repairQueued).toBe(false));
    expect(shouldPollV2Runtime(session, Date.now() + 60_000)).toBe(true);
  });
});

it("queues one more repair for a hint that arrives while a repair is running", async () => {
  await withV2RuntimeFixture(async ({ runtime, http, directory }) => {
    const { session } = await finishedTurnWithChild(runtime, http, directory, "hint");
    await vi.waitFor(() => expect(session.repairQueued).toBe(false));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const reconcile = vi
      .spyOn(runtime, "reconcile")
      .mockImplementation(async () => {})
      .mockImplementationOnce(() => gate);
    runtime.scheduleRepair(session, false);
    await vi.waitFor(() => expect(reconcile).toHaveBeenCalledTimes(1));
    requestV2FollowUpRepair(runtime, session);
    release();
    await vi.waitFor(() => expect(reconcile.mock.calls.length).toBeGreaterThanOrEqual(2));
  });
});
