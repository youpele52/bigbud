import { CommandId, MessageId, ThreadId, type OrchestrationEvent } from "@bigbud/contracts";
import { Stream } from "effect";
import { describe, expect, it } from "vitest";

import {
  lastTurnStartModes,
  makeAccessFixture,
  type AccessFixture,
} from "./ChildAccessSyncReactor.test.helpers.ts";
import { withDatabase } from "./OrchestrationEngine.test.runtime.ts";

async function withFixture(run: (fixture: AccessFixture) => Promise<void>) {
  await withDatabase("child-access-turns-", async (dbPath) => {
    const fixture = await makeAccessFixture(dbPath);
    try {
      await run(fixture);
    } finally {
      await fixture.dispose();
    }
  });
}

const turnStart = (threadId: string, messageId: string, runtimeMode: string) =>
  ({
    type: "thread.turn.start",
    commandId: CommandId.make(`turn-${messageId}`),
    threadId: ThreadId.make(threadId),
    message: {
      messageId: MessageId.make(messageId),
      role: "user",
      text: "Plan it",
      attachments: [],
    },
    runtimeMode,
    interactionMode: "plan",
    createdAt: new Date().toISOString(),
  }) as never;

/** Every event since the start, as the pump returns only new ones. */
async function allEvents(f: AccessFixture): Promise<ReadonlyArray<OrchestrationEvent>> {
  return Array.from(await f.run(Stream.runCollect(f.engine.readEvents(0))));
}

async function waitFor(check: () => Promise<boolean>) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("timed out");
}

describe("ChildAccessSyncReactor — turns on a following child", () => {
  it("keeps a child linked at the parent's level when a send carries a stale level", async () => {
    await withFixture(async (f) => {
      await f.createThread("parent");
      await f.createThread("child", { parent: "parent" });
      // The user toggles Plan while the child works; the parent then lowers its access.
      await f.setSession("child", "running", "turn-1");
      await f.userSetAccess("parent", "approval-required");
      await f.pump();
      await f.setSession("child", "ready", null);
      await f.pump();
      expect(await f.thread("child")).toMatchObject({ runtimeMode: "approval-required" });

      // The composer sends the server's current access with a fresh client command ID...
      await f.userSetAccess("child", "approval-required");
      // ...and a turn start still carrying the level the draft held before the sync.
      await f.dispatch(turnStart("child", "message-stale", "full-access"));
      await f.pump();

      expect(await f.thread("child")).toMatchObject({
        runtimeMode: "approval-required",
        accessFollowsParent: true,
      });
      expect(lastTurnStartModes(await allEvents(f), "child")).toMatchObject({
        runtimeMode: "approval-required",
        interactionMode: "plan",
      });
    });
  });

  it("keeps a lower level a turn asks for, and an unlinked child's own level", async () => {
    await withFixture(async (f) => {
      await f.createThread("parent");
      await f.createThread("lower", { parent: "parent" });
      await f.createThread("unlinked", { parent: "parent" });
      await f.userSetAccess("unlinked", "auto-accept-edits");
      await f.pump();

      await f.dispatch(turnStart("lower", "message-lower", "approval-required"));
      await f.dispatch(turnStart("unlinked", "message-unlinked", "full-access"));
      const events = await allEvents(f);
      expect(lastTurnStartModes(events, "lower")).toMatchObject({
        runtimeMode: "approval-required",
      });
      expect(lastTurnStartModes(events, "unlinked")).toMatchObject({ runtimeMode: "full-access" });
      expect(await f.thread("lower")).toMatchObject({
        runtimeMode: "full-access",
        accessFollowsParent: true,
      });
    });
  });

  it("runs a prompt queued before the parent lowered access at the parent's level", async () => {
    await withFixture(async (f) => {
      await f.createThread("parent");
      await f.createThread("child", { parent: "parent" });
      await f.setSession("child", "running", "turn-1");
      await f.dispatch(turnStart("child", "message-queued", "full-access"));
      expect((await f.thread("child")).queuedPrompts).toHaveLength(1);
      await f.userSetAccess("parent", "approval-required");
      await f.pump();
      expect(f.handler.deferredCount()).toBe(1);

      // The engine flushes the queue the moment the turn ends, before the deferred sync lands.
      await f.setSession("child", "ready", null);
      await waitFor(async () => !!lastTurnStartModes(await allEvents(f), "child"));
      expect(await f.thread("child")).toMatchObject({ runtimeMode: "full-access" });
      expect(lastTurnStartModes(await allEvents(f), "child")).toMatchObject({
        runtimeMode: "approval-required",
      });
      await f.pump();
      expect((await f.thread("child")).accessFollowsParent).toBe(true);
    });
  });

  // "synced": the child was lowered before the restart, so the startup resync skips it.
  // "pending": the child was still busy, so only the parent's level can clamp the prompt.
  it.each(["synced", "pending"] as const)(
    "sends a held prompt at the parent's level after a restart (%s)",
    (state) =>
      withDatabase("child-access-turns-restart-", async (dbPath) => {
        const first = await makeAccessFixture(dbPath);
        try {
          await first.createThread("parent");
          await first.createThread("child", { parent: "parent" });
          await first.setSession("child", "running", "turn-1");
          await first.dispatch(turnStart("child", "message-held", "full-access"));
          await first.dispatch({
            type: "thread.session.stop",
            commandId: CommandId.make("hold-child-queue"),
            threadId: ThreadId.make("child"),
            createdAt: new Date().toISOString(),
          });
          await first.userSetAccess("parent", "approval-required");
          await first.pump();
          if (state === "synced") {
            await first.setSession("child", "ready", null);
            await first.pump();
          }
          expect(await first.thread("child")).toMatchObject({
            runtimeMode: state === "synced" ? "approval-required" : "full-access",
            queueHold: true,
          });
        } finally {
          await first.dispose();
        }

        const restarted = await makeAccessFixture(dbPath);
        try {
          // The provider's session ended while the server was stopped.
          if (state === "pending") await restarted.setSession("child", "ready", null);
          const model = await restarted.run(restarted.engine.getReadModel());
          // Precondition of the defect: the idle parent is not in the startup read model.
          expect(model.threads.map((thread) => thread.id)).not.toContain("parent");
          const child = model.threads.find((thread) => thread.id === "child")!;
          const prompt = child.queuedPrompts![0]!;
          await restarted.dispatch({
            type: "thread.queued-prompt.flush",
            commandId: CommandId.make("send-now-held"),
            threadId: ThreadId.make("child"),
            messageIds: [prompt.id],
            messageId: prompt.id,
            promptVersions: [{ id: prompt.id, createdAt: prompt.createdAt, alreadySent: false }],
            expectedTurnId: null,
            expectedSessionEpoch: child.session?.sessionEpoch ?? 0,
            releaseSettings: { runtimeMode: "full-access", interactionMode: "default" },
            userRelease: true,
            createdAt: new Date().toISOString(),
          });
          const events = await allEvents(restarted);
          expect(lastTurnStartModes(events, "child")).toMatchObject({
            runtimeMode: "approval-required",
          });
          expect(
            events.some(
              (event) =>
                event.commandId === "send-now-held" && event.type === "thread.runtime-mode-set",
            ),
          ).toBe(false);
          expect(await restarted.thread("child")).toMatchObject({
            runtimeMode: state === "synced" ? "approval-required" : "full-access",
            accessFollowsParent: true,
          });
        } finally {
          await restarted.dispose();
        }
      }),
  );
});
