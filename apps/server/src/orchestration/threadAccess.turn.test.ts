import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { projectEvent } from "./projector.ts";
import { makeEvent } from "./projector.test.helpers.ts";
import { createEmptyReadModel } from "./projectorReadModel.ts";
import { followedReleaseModes, followedTurnModes } from "./threadAccess.turn.ts";

const createdAt = "2026-12-22T08:00:00.000Z";
const parentRef = { threadId: "parent", title: "parent", projectId: "project-1" };

const created = (sequence: number, threadId: string, extra: Record<string, unknown>) =>
  makeEvent({
    sequence,
    type: "thread.created",
    aggregateKind: "thread",
    aggregateId: threadId,
    occurredAt: createdAt,
    commandId: `create-${threadId}`,
    payload: {
      threadId,
      projectId: "project-1",
      title: threadId,
      modelSelection: { provider: "claudeAgent", model: "claude-sonnet-4-6" },
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdAt,
      updatedAt: createdAt,
      ...extra,
    },
  });

/** A Claude parent at `parentLevel` and a following child that still runs at full access. */
async function family(parentLevel: "full-access" | "approval-required", follows = true) {
  let model = createEmptyReadModel(createdAt);
  const parentOption = parentLevel === "full-access" ? "bypassPermissions" : "default";
  for (const event of [
    created(1, "parent", {
      runtimeMode: parentLevel,
      providerModeSelection: { mode: { option: parentOption } },
    }),
    created(2, "child", {
      runtimeMode: "full-access",
      providerModeSelection: { mode: { option: "bypassPermissions" } },
      parentThread: parentRef,
      ...(follows ? {} : { accessFollowsParent: false }),
    }),
  ]) {
    model = await Effect.runPromise(projectEvent(model, event));
  }
  const child = model.threads.find((thread) => thread.id === "child")!;
  return { model, child: follows ? child : { ...child, accessFollowsParent: false } };
}

describe("threadAccess.turn", () => {
  it("keeps a following child's access in release settings and applies its Plan toggle", async () => {
    const { model, child } = await family("full-access");
    expect(
      followedReleaseModes(model, child, {
        runtimeMode: "auto-accept-edits",
        interactionMode: "plan",
        providerModeSelection: { mode: { option: "plan", base: "acceptEdits" } },
      }),
    ).toEqual({
      runtimeMode: "full-access",
      interactionMode: "plan",
      providerModeSelection: { mode: { option: "plan", base: "bypassPermissions" } },
    });
  });

  it("runs a turn at the thread's access, never above a parent that lowered it", async () => {
    const lowered = await family("approval-required");
    expect(
      followedTurnModes(lowered.model, lowered.child, {
        runtimeMode: "full-access",
        interactionMode: "plan",
        providerModeSelection: { mode: { option: "plan", base: "bypassPermissions" } },
      }),
    ).toEqual({
      runtimeMode: "approval-required",
      interactionMode: "plan",
      providerModeSelection: { mode: { option: "plan", base: "default" } },
    });
    // A lower level the turn asked for is kept.
    const same = await family("full-access");
    const lower = { runtimeMode: "approval-required", interactionMode: "default" } as const;
    expect(followedTurnModes(same.model, same.child, lower)).toEqual(lower);
  });

  it("fails closed to the child's own access when its parent is not loaded", async () => {
    const { model, child } = await family("approval-required");
    const withoutParent = {
      ...model,
      threads: model.threads.filter((thread) => thread.id !== "parent"),
    };
    const requested = {
      runtimeMode: "full-access",
      interactionMode: "default",
      providerModeSelection: { mode: { option: "bypassPermissions" } },
    } as const;
    // The sync already lowered the child before a restart; the stale prompt still asks for more.
    const lowered = {
      ...child,
      runtimeMode: "approval-required" as const,
      providerModeSelection: { mode: { option: "default" } },
    };
    expect(followedTurnModes(withoutParent, lowered, requested)).toMatchObject({
      runtimeMode: "approval-required",
      providerModeSelection: { mode: { option: "default" } },
    });
    expect(followedReleaseModes(withoutParent, lowered, requested)).toMatchObject({
      runtimeMode: "approval-required",
    });
    // A deleted parent no longer has followers.
    const parent = model.threads.find((thread) => thread.id === "parent")!;
    const deleted = {
      ...model,
      threads: [...withoutParent.threads, { ...parent, deletedAt: createdAt }],
    };
    expect(followedTurnModes(deleted, lowered, requested)).toEqual(requested);
  });

  it("leaves a child that no longer follows its parent alone", async () => {
    const { model, child } = await family("approval-required", false);
    const requested = {
      runtimeMode: "full-access",
      interactionMode: "default",
      providerModeSelection: { mode: { option: "bypassPermissions" } },
    } as const;
    expect(followedTurnModes(model, child, requested)).toEqual(requested);
    expect(followedReleaseModes(model, child, requested)).toEqual(requested);
  });
});
