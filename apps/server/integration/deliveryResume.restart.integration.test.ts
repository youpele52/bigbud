import { DEFAULT_MODEL_BY_PROVIDER } from "@bigbud/contracts/constants/model.constant.ts";
import { CommandId, MessageId } from "@bigbud/contracts/core/baseSchemas.ts";
import type { OrchestrationCommand } from "@bigbud/contracts/orchestration/orchestration.commands.ts";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createRuntime,
  engineFor,
} from "../src/orchestration/Layers/OrchestrationEngine.test.runtime.ts";
import {
  directCoordinator,
  isLive,
  openDeliveryClient,
} from "./deliveryResume.integration.shared.ts";
import { PROJECT_ID, THREAD_ID } from "./orchestrationEngine.integration.shared.ts";

const createdAt = "2026-11-28T00:00:00.000Z";
const model = DEFAULT_MODEL_BY_PROVIDER.codex;

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

function seedCommands(workspaceDir: string): ReadonlyArray<OrchestrationCommand> {
  return [
    {
      type: "project.create",
      commandId: CommandId.makeUnsafe("cmd-resume-project"),
      projectId: PROJECT_ID,
      title: "Resume Project",
      workspaceRoot: workspaceDir,
      defaultModelSelection: { provider: "codex", model },
      createdAt,
    },
    {
      type: "thread.create",
      commandId: CommandId.makeUnsafe("cmd-resume-thread"),
      threadId: THREAD_ID,
      projectId: PROJECT_ID,
      title: "Resume Thread",
      modelSelection: { provider: "codex", model },
      interactionMode: "default",
      runtimeMode: "approval-required",
      branch: null,
      worktreePath: workspaceDir,
      createdAt,
    },
    {
      // The turn is requested and gated when the backend dies: mid-turn from the user's view.
      type: "thread.turn.start",
      commandId: CommandId.makeUnsafe("cmd-resume-send"),
      threadId: THREAD_ID,
      message: {
        messageId: MessageId.makeUnsafe("resume-first"),
        role: "user",
        text: "first",
        attachments: [],
      },
      runtimeMode: "approval-required",
      interactionMode: "default",
      createdAt,
    },
  ];
}

describe("delivery resume: backend restart mid-turn", () => {
  it("replays restart recovery from the persisted cursor under a new server epoch", async () => {
    const rootDir = await mkdtemp(join(tmpdir(), "bigbud-delivery-restart-"));
    cleanups.push(() => rm(rootDir, { recursive: true, force: true }));
    const dbPath = join(rootDir, "state.sqlite");

    // Before the crash: the window applied everything the first backend committed.
    const before = createRuntime(dbPath);
    const beforeEngine = await engineFor(before);
    for (const command of seedCommands(rootDir)) {
      await before.runPromise(beforeEngine.dispatch(command));
    }
    const beforeModel = await before.runPromise(beforeEngine.getReadModel());
    expect(beforeModel.threads[0]?.pendingTurnStart?.messageId).toBe("resume-first");
    const beforeCoordinator = directCoordinator();
    const window = openDeliveryClient({
      engine: beforeEngine,
      coordinator: beforeCoordinator,
      consumerId: "main-window",
      appliedSequence: 0,
    });
    await window.applyThrough(beforeModel.snapshotSequence);
    const cursor = window.applied();
    await window.drop();
    await beforeCoordinator.close();
    await before.dispose();

    // The restarted backend settles the orphaned turn start while it builds.
    const after = createRuntime(dbPath);
    cleanups.push(() => after.dispose());
    const afterEngine = await engineFor(after);
    await vi.waitFor(async () => {
      const model = await Effect.runPromise(afterEngine.getReadModel());
      if (model.threads[0]?.pendingTurnStart != null) throw new Error("orphan not settled");
    });
    const afterModel = await after.runPromise(afterEngine.getReadModel());
    expect(afterModel.snapshotSequence).toBeGreaterThan(cursor);
    const afterCoordinator = directCoordinator();
    cleanups.push(() => afterCoordinator.close());
    expect(afterCoordinator.serverEpoch).not.toBe(beforeCoordinator.serverEpoch);

    const resumed = openDeliveryClient({
      engine: afterEngine,
      coordinator: afterCoordinator,
      consumerId: "main-window",
      appliedSequence: cursor,
    });
    const live = await resumed.until(isLive);
    expect(live).toMatchObject({
      acknowledgedSequence: cursor,
      replayThroughSequence: afterModel.snapshotSequence,
    });
    await resumed.applyThrough(afterModel.snapshotSequence);

    // Replay, not a baseline: sequences are global in SQLite, so the old cursor stays valid.
    expect(resumed.recoveries).toEqual([]);
    expect([...resumed.serverEpochs]).toEqual([afterCoordinator.serverEpoch]);
    expect(resumed.events[0]?.sequence).toBe(cursor + 1);
    // The window ends on the restart's settlement, matching the server's read model.
    const settled = resumed.events.findLast((event) => event.type === "thread.session-set");
    expect(settled?.payload).toMatchObject({
      threadId: THREAD_ID,
      session: { status: "stopped", activeTurnId: null },
    });
    expect(afterModel.threads[0]?.session).toMatchObject({ status: "stopped" });
    expect(afterModel.threads[0]?.pendingTurnStart ?? null).toBeNull();
    await resumed.drop();
  });
});
