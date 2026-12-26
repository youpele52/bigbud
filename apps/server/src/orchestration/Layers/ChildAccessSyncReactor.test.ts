import { CommandId, ThreadId } from "@bigbud/contracts";
import { Effect, Option } from "effect";
import { describe, expect, it } from "vitest";

import { makeChildAccessSyncHandler } from "./ChildAccessSyncReactor.events.ts";
import { resyncDivergedChildren } from "./ChildAccessSyncReactor.resync.ts";
import {
  accessSyncEvents,
  activityKinds,
  createdAt,
  makeAccessFixture,
  testRegistry,
  type AccessFixture,
} from "./ChildAccessSyncReactor.test.helpers.ts";
import { withDatabase } from "./OrchestrationEngine.test.runtime.ts";

async function withFixture(run: (fixture: AccessFixture) => Promise<void>) {
  await withDatabase("child-access-sync-", async (dbPath) => {
    const fixture = await makeAccessFixture(dbPath);
    try {
      await run(fixture);
    } finally {
      await fixture.dispose();
    }
  });
}

describe("ChildAccessSyncReactor", () => {
  it("syncs same- and cross-provider children and cascades to grandchildren", async () => {
    await withFixture(async (f) => {
      await f.createThread("parent");
      await f.createThread("codex-child", { parent: "parent" });
      await f.createThread("claude-child", { parent: "parent", provider: "claudeAgent" });
      await f.createThread("grandchild", { parent: "codex-child" });
      await f.pump();

      await f.userSetAccess("parent", "approval-required");
      await f.pump();

      expect(await f.thread("codex-child")).toMatchObject({
        runtimeMode: "approval-required",
        providerModeSelection: {
          mode: { option: "default" },
          permissions: { option: ":read-only" },
        },
        accessFollowsParent: true,
      });
      expect(await f.thread("claude-child")).toMatchObject({
        runtimeMode: "approval-required",
        providerModeSelection: { mode: { option: "default" } },
      });
      expect(await f.thread("grandchild")).toMatchObject({ runtimeMode: "approval-required" });
      expect(activityKinds(await f.thread("codex-child"))).toContain("thread.access.synced");
      // The SQL projection stores the flag the read model reports.
      expect(
        await f.run(
          f.sql`SELECT access_follows_parent AS value FROM projection_threads WHERE thread_id = 'grandchild'`,
        ),
      ).toEqual([{ value: 1 }]);
    });
  });

  it("stops following after a manual change until Follow parent re-links and syncs", async () => {
    await withFixture(async (f) => {
      await f.createThread("parent");
      await f.createThread("child", { parent: "parent" });
      await f.userSetAccess("child", "auto-accept-edits");
      await f.pump();
      expect(await f.thread("child")).toMatchObject({ accessFollowsParent: false });

      await f.userSetAccess("parent", "approval-required");
      await f.pump();
      expect(await f.thread("child")).toMatchObject({ runtimeMode: "auto-accept-edits" });

      await f.dispatch({
        type: "thread.access.follow-parent",
        commandId: CommandId.make("follow-parent-1"),
        threadId: ThreadId.make("child"),
        createdAt: new Date().toISOString(),
      });
      await f.pump();
      expect(await f.thread("child")).toMatchObject({
        runtimeMode: "approval-required",
        accessFollowsParent: true,
      });
      expect(
        await f.run(
          f.sql`SELECT access_follows_parent AS value FROM projection_threads WHERE thread_id = 'child'`,
        ),
      ).toEqual([{ value: 1 }]);
    });
  });

  it("does not sync twice when the same events are handled again", async () => {
    await withFixture(async (f) => {
      await f.createThread("parent");
      await f.createThread("child", { parent: "parent" });
      await f.userSetAccess("parent", "approval-required");
      const first = await f.pump();
      expect(accessSyncEvents(first)).toHaveLength(1);

      // A restarted reactor (fresh state) replaying the same events dispatches nothing new.
      const replay = makeChildAccessSyncHandler({
        engine: f.engine,
        sql: f.sql,
        registry: Option.some(testRegistry),
      });
      for (const event of first) await f.run(replay.handleEvent(event));
      expect(accessSyncEvents(await f.pump())).toHaveLength(0);
    });
  });

  it("skips a child that is being deleted", async () => {
    await withFixture(async (f) => {
      await f.createThread("parent");
      await f.createThread("child", { parent: "parent" });
      await f.dispatch({
        type: "thread.delete",
        commandId: CommandId.make("delete-child"),
        threadId: ThreadId.make("child"),
      } as never);
      await f.userSetAccess("parent", "approval-required");
      const events = await f.pump();
      expect(accessSyncEvents(events)).toHaveLength(0);
      expect(await f.thread("child")).toMatchObject({ runtimeMode: "full-access" });
    });
  });

  it("keeps the child's level and warns when its provider cannot follow", async () => {
    await withFixture(async (f) => {
      await f.createThread("parent");
      await f.createThread("muse-child", {
        parent: "parent",
        provider: "muse",
        runtimeMode: "auto-accept-edits",
      });
      await f.userSetAccess("parent", "approval-required");
      await f.pump();
      const child = await f.thread("muse-child");
      expect(child).toMatchObject({ runtimeMode: "auto-accept-edits" });
      expect(child.accessFollowsParent).not.toBe(false);
      const warning = child.activities.find(
        (activity) => activity.kind === "thread.access.sync-failed",
      );
      expect(warning?.payload).toMatchObject({ severity: "warning" });
      expect(warning?.summary).toMatch(/^Permissions did not follow the parent \(Supervised\): /);
    });
  });

  it("never interrupts a running turn: the sync waits until the child is idle", async () => {
    await withFixture(async (f) => {
      await f.createThread("parent");
      await f.createThread("child", { parent: "parent" });
      await f.setSession("child", "running", "turn-1");
      await f.userSetAccess("parent", "approval-required");
      await f.pump();
      expect(await f.thread("child")).toMatchObject({
        runtimeMode: "full-access",
        session: { status: "running", activeTurnId: "turn-1" },
      });
      expect(f.handler.deferredCount()).toBe(1);

      await f.setSession("child", "ready", null);
      await f.pump();
      const child = await f.thread("child");
      expect(child).toMatchObject({ runtimeMode: "approval-required" });
      expect(f.handler.deferredCount()).toBe(0);
      // Attached to the latest turn so the web work log, which shows only that turn, lists it.
      const synced = child.activities.find((a) => a.kind === "thread.access.synced");
      expect(child.latestTurn?.turnId).toBe("turn-1");
      expect(synced?.turnId).toBe("turn-1");
      expect(synced?.summary).toMatch(/^Permissions .* Supervised to match the parent$/);
    });
  });

  it("stops at a corrupt parent cycle", async () => {
    await withFixture(async (f) => {
      await f.createThread("parent");
      await f.createThread("child", { parent: "parent" });
      // Only the projection points back; the read model keeps the real tree.
      await f.run(
        f.sql`UPDATE projection_threads SET parent_thread_id = 'child' WHERE thread_id = 'parent'`,
      );
      await f.userSetAccess("parent", "approval-required");
      const events = await f.pump();
      expect(accessSyncEvents(events).map((event) => event.aggregateId)).toEqual(["child"]);
      expect(await f.thread("parent")).toMatchObject({ runtimeMode: "approval-required" });
      await Effect.runPromise(Effect.void);
    });
  });

  it("defers instead of refusing when a turn starts after the busy check", async () => {
    await withFixture(async (f) => {
      await f.createThread("parent");
      await f.createThread("child", { parent: "parent" });
      const idleSnapshot = await f.thread("child");
      await f.setSession("child", "running", "turn-1");
      await f.userSetAccess("parent", "approval-required");
      expect(await f.run(f.handler.syncFromParent(idleSnapshot, "late-turn", createdAt))).toBe(
        "deferred",
      );
      const child = await f.thread("child");
      expect(child).toMatchObject({ runtimeMode: "full-access" });
      expect(activityKinds(child)).not.toContain("thread.access.sync-failed");
      expect(f.handler.deferredCount()).toBe(1);
    });
  });

  it("syncs nothing when a parent's mode change leaves its access alone", async () => {
    await withFixture(async (f) => {
      await f.createThread("parent");
      // This provider cannot follow, so every sync attempt leaves a visible warning.
      await f.createThread("muse-child", { parent: "parent", provider: "muse" });
      await f.userSetAccess("parent", "approval-required");
      await f.pump();
      const warnings = async () =>
        activityKinds(await f.thread("muse-child")).filter(
          (kind) => kind === "thread.access.sync-failed",
        ).length;
      expect(await warnings()).toBe(1);

      await f.userSetInteraction("parent", "plan");
      await f.pump();
      expect((await f.thread("parent")).interactionMode).toBe("plan");
      expect(await warnings()).toBe(1);
    });
  });

  it("re-syncs a child left waiting when the server restarted", async () => {
    await withDatabase("child-access-restart-", async (dbPath) => {
      const before = await makeAccessFixture(dbPath);
      await before.createThread("parent");
      await before.createThread("child", { parent: "parent" });
      await before.setSession("child", "running", "turn-1");
      await before.userSetAccess("parent", "approval-required");
      await before.pump();
      expect(before.handler.deferredCount()).toBe(1);
      await before.setSession("child", "ready", null);
      await before.dispose();

      // A fresh handler has lost the deferred child; the startup re-sync finds it.
      const after = await makeAccessFixture(dbPath);
      try {
        const deps = {
          engine: after.engine,
          sql: after.sql,
          registry: Option.some(testRegistry),
          handler: after.handler,
        };
        expect(after.handler.deferredCount()).toBe(0);
        await after.run(resyncDivergedChildren(deps));
        expect(await after.thread("child")).toMatchObject({
          runtimeMode: "approval-required",
          accessFollowsParent: true,
        });
        // Nothing has drifted any more, so another start dispatches nothing.
        await after.pump();
        await after.run(resyncDivergedChildren(deps));
        expect(accessSyncEvents(await after.pump())).toHaveLength(0);
      } finally {
        await after.dispose();
      }
    });
  });

  it("does not repeat a refusal notice on every restart", async () => {
    await withDatabase("child-access-refusal-restart-", async (dbPath) => {
      const before = await makeAccessFixture(dbPath);
      await before.createThread("parent");
      await before.createThread("muse-child", {
        parent: "parent",
        provider: "muse",
        runtimeMode: "auto-accept-edits",
      });
      await before.userSetAccess("parent", "approval-required");
      await before.pump();
      await before.dispose();

      for (let restart = 0; restart < 2; restart += 1) {
        const after = await makeAccessFixture(dbPath);
        try {
          await after.run(
            resyncDivergedChildren({
              engine: after.engine,
              sql: after.sql,
              registry: Option.some(testRegistry),
              handler: after.handler,
            }),
          );
          const kinds = activityKinds(await after.thread("muse-child"));
          expect(kinds.filter((kind) => kind === "thread.access.sync-failed")).toHaveLength(1);
        } finally {
          await after.dispose();
        }
      }
    });
  });
});
