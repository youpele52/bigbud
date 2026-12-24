import { CommandId, ThreadId } from "@bigbud/contracts";
import { Option } from "effect";
import { describe, expect, it } from "vitest";

import { seedAccessGroups } from "../threadAccess.groups.ts";
import { classifyAccessHistory } from "./ChildAccessSyncReactor.reconcile.history.ts";
import {
  prepareReconcileGate,
  reconcileExistingChildrenPage,
} from "./ChildAccessSyncReactor.reconcile.ts";
import {
  forgetAccessSources,
  makeAccessFixture,
  testRegistry,
  type AccessFixture,
} from "./ChildAccessSyncReactor.test.helpers.ts";
import { withDatabase } from "./OrchestrationEngine.test.runtime.ts";

const row = (type: string, payload: Record<string, unknown>, commandId = "user-1") => ({
  type,
  commandId,
  payload: JSON.stringify(payload),
  turnShared: 0,
});

describe("ChildAccessSyncReactor reconcile", () => {
  it("marks children changed by hand, syncs the rest once, and resumes by page", async () => {
    await withDatabase("child-access-reconcile-", async (dbPath) => {
      // An install from before access following: events carry no access source.
      const before = await makeAccessFixture(dbPath);
      await before.createThread("parent");
      await before.createThread("a-user", { parent: "parent" });
      await before.createThread("b-turn", { parent: "parent", runtimeMode: "auto-accept-edits" });
      await before.createThread("c-plain", { parent: "parent", runtimeMode: "approval-required" });
      await before.createThread("d-plan", { parent: "parent", runtimeMode: "approval-required" });
      await before.userSetAccess("a-user", "auto-accept-edits");
      // A user's Plan toggle is a mode change but not an Access change.
      await before.userSetInteraction("d-plan", "plan");
      await before.dispatch({
        type: "thread.turn.start",
        commandId: CommandId.make("turn-b"),
        threadId: ThreadId.make("b-turn"),
        message: { messageId: "message-b" as never, role: "user", text: "Go", attachments: [] },
        runtimeMode: "auto-accept-edits",
        interactionMode: "default",
        createdAt: new Date().toISOString(),
      } as never);
      // A mode change carried by that turn start shares its command ID.
      await before.run(before.sql`
        INSERT INTO orchestration_events (event_id, aggregate_kind, stream_id, stream_version,
          event_type, occurred_at, command_id, causation_event_id, correlation_id, actor_kind,
          payload_json, metadata_json)
        VALUES ('legacy-turn-mode', 'thread', 'b-turn', 1000, 'thread.runtime-mode-set',
          '2026-12-01T00:00:00.000Z', 'turn-b', NULL, NULL, 'client',
          '{"threadId":"b-turn","runtimeMode":"auto-accept-edits","updatedAt":"2026-12-01T00:00:00.000Z"}',
          '{}')
      `);
      await forgetAccessSources(before);
      await before.dispose();

      const after = await makeAccessFixture(dbPath);
      try {
        const deps = {
          engine: after.engine,
          sql: after.sql,
          registry: Option.some(testRegistry),
          handler: after.handler,
          pageSize: 2,
        };
        expect(await after.run(reconcileExistingChildrenPage(deps))).toBe(false);
        expect(
          await after.run(
            after.sql`SELECT after_thread_id AS "after", completed FROM thread_access_follow_reconcile`,
          ),
        ).toEqual([{ after: "b-turn", completed: 0 }]);
        expect(await after.run(reconcileExistingChildrenPage(deps))).toBe(false);
        expect(await after.run(reconcileExistingChildrenPage(deps))).toBe(true);

        expect(await after.thread("a-user")).toMatchObject({
          runtimeMode: "auto-accept-edits",
          accessFollowsParent: false,
        });
        expect(await after.thread("b-turn")).toMatchObject({
          runtimeMode: "full-access",
          accessFollowsParent: true,
        });
        expect(await after.thread("c-plain")).toMatchObject({
          runtimeMode: "full-access",
          accessFollowsParent: true,
        });
        // Follows and keeps its own Plan mode.
        expect(await after.thread("d-plan")).toMatchObject({
          runtimeMode: "full-access",
          interactionMode: "plan",
          accessFollowsParent: true,
        });

        // Done for good: another start dispatches nothing.
        const [{ count }] = (await after.run(
          after.sql`SELECT COUNT(*) AS count FROM orchestration_events`,
        )) as ReadonlyArray<{ count: number }> as [{ count: number }];
        expect(await after.run(reconcileExistingChildrenPage(deps))).toBe(true);
        expect(
          await after.run(after.sql`SELECT COUNT(*) AS count FROM orchestration_events`),
        ).toEqual([{ count }]);
      } finally {
        await after.dispose();
      }
    });
  });

  it("never lets live propagation overwrite a child the reconcile has not classified", async () => {
    await withDatabase("child-access-reconcile-gate-", async (dbPath) => {
      const before = await makeAccessFixture(dbPath);
      await before.createThread("p");
      // c1 and its child g1 were both set by hand; c2 still had its creation level.
      await before.createThread("c1", { parent: "p" });
      await before.createThread("c2", { parent: "p", runtimeMode: "auto-accept-edits" });
      await before.createThread("g1", { parent: "c1" });
      await before.createThread("g2", { parent: "c2" });
      await before.userSetAccess("c1", "auto-accept-edits");
      await before.userSetAccess("g1", "approval-required");
      await before.userSetAccess("g2", "approval-required");
      await forgetAccessSources(before);
      await before.dispose();

      const after = await makeAccessFixture(dbPath);
      try {
        const deps = {
          engine: after.engine,
          sql: after.sql,
          registry: Option.some(testRegistry),
          handler: after.handler,
          pageSize: 1,
        };
        // As the reactor starts: the gate closes before its subscription sees any event.
        await after.skipHistory();
        await after.run(prepareReconcileGate(deps));
        const page = async (f: AccessFixture) => {
          const done = await f.run(reconcileExistingChildrenPage(deps));
          // The live handler sees every event the reconcile emitted before the next child.
          await f.pump();
          return done;
        };
        expect(await page(after)).toBe(false); // c1 is marked "set by you".
        // A live change while the reconcile runs reaches only classified children.
        await after.userSetAccess("p", "auto-accept-edits");
        await after.pump();
        expect(await page(after)).toBe(false); // c2 follows p.
        expect(await page(after)).toBe(false); // g1
        expect(await page(after)).toBe(false); // g2
        expect(await page(after)).toBe(true);

        expect(await after.thread("c1")).toMatchObject({
          runtimeMode: "auto-accept-edits",
          accessFollowsParent: false,
        });
        expect(await after.thread("c2")).toMatchObject({
          runtimeMode: "auto-accept-edits",
          accessFollowsParent: true,
        });
        for (const id of ["g1", "g2"]) {
          expect(await after.thread(id)).toMatchObject({
            runtimeMode: "approval-required",
            accessFollowsParent: false,
          });
        }
        // Once finished, propagation reaches every following child again.
        await after.dispatch({
          type: "thread.access.follow-parent",
          commandId: CommandId.make("follow-g2"),
          threadId: ThreadId.make("g2"),
          createdAt: new Date().toISOString(),
        });
        await after.pump();
        await after.userSetAccess("p", "full-access");
        await after.pump();
        expect(await after.thread("g2")).toMatchObject({
          runtimeMode: "full-access",
          accessFollowsParent: true,
        });
      } finally {
        await after.dispose();
      }
    });
  });

  it("classifies only real access changes in a child's history", () => {
    const claude = seedAccessGroups("claudeAgent");
    const created = row("thread.created", {
      runtimeMode: "approval-required",
      interactionMode: "default",
      providerModeSelection: { mode: { option: "default" } },
    });
    const planToggle = row("thread.provider-modes-set", {
      selection: { mode: { option: "plan", base: "default" } },
      runtimeMode: "approval-required",
      interactionMode: "plan",
    });
    expect(classifyAccessHistory(claude, [created, planToggle])).toBe("following");
    // A raise waiting for the provider's confirmation keeps the old level until confirmed.
    const pendingRaise = row("thread.provider-modes-set", {
      selection: { mode: { option: "default" } },
      pendingSelection: { mode: { option: "bypassPermissions" } },
      runtimeMode: "approval-required",
      interactionMode: "default",
    });
    expect(classifyAccessHistory(claude, [created, pendingRaise])).toBe("user");
    const confirmedByServer = row(
      "thread.provider-modes-set",
      {
        selection: { mode: { option: "bypassPermissions" } },
        runtimeMode: "full-access",
        interactionMode: "default",
      },
      "server:provider-mode-confirm:1",
    );
    expect(classifyAccessHistory(claude, [created, confirmedByServer])).toBe("following");
    expect(
      classifyAccessHistory(claude, [created, { ...planToggle, turnShared: 1 }, pendingRaise]),
    ).toBe("user");
    expect(
      classifyAccessHistory(claude, [
        created,
        row("thread.runtime-mode-set", { runtimeMode: "full-access", accessSource: "parent" }),
      ]),
    ).toBe("stamped");
  });
});
