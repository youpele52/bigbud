import { CommandId, ThreadId, type OrchestrationCommand } from "@bigbud/contracts";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { decideOrchestrationCommand } from "./decider.ts";
import { projectEvent } from "./projector.ts";
import { createEmptyReadModel } from "./projectorReadModel.ts";
import { makeEvent } from "./projector.test.helpers.ts";

const createdAt = "2026-12-22T08:00:00.000Z";
let sequence = 0;

const event = (
  threadId: string,
  type: string,
  payload: Record<string, unknown>,
  commandId?: string,
) =>
  makeEvent({
    sequence: ++sequence,
    type: type as never,
    aggregateKind: "thread",
    aggregateId: threadId,
    occurredAt: createdAt,
    commandId: commandId ?? `cmd-${sequence}`,
    payload: { threadId, ...payload },
  });

const created = (threadId: string, extra: Record<string, unknown> = {}) =>
  event(threadId, "thread.created", {
    projectId: "project-1",
    title: threadId,
    modelSelection: { provider: "claudeAgent", model: "claude-sonnet-4-6" },
    runtimeMode: "approval-required",
    interactionMode: "default",
    providerModeSelection: { mode: { option: "default" } },
    branch: null,
    worktreePath: null,
    createdAt,
    updatedAt: createdAt,
    ...extra,
  });

const parentRef = { threadId: "parent", title: "parent", projectId: "project-1" };

async function project(events: ReadonlyArray<ReturnType<typeof makeEvent>>) {
  let model = createEmptyReadModel(createdAt);
  for (const next of events) model = await Effect.runPromise(projectEvent(model, next));
  return model;
}

const family = () => project([created("parent"), created("child", { parentThread: parentRef })]);

async function decide(model: Awaited<ReturnType<typeof family>>, command: Record<string, unknown>) {
  const result = await Effect.runPromise(
    decideOrchestrationCommand({
      command: { createdAt, ...command } as unknown as OrchestrationCommand,
      readModel: model,
    }),
  );
  return Array.isArray(result) ? result : [result];
}

const providerModes = (commandId: string, threadId: string, option: string, extra = {}) => ({
  type: "thread.provider-modes.set",
  commandId: CommandId.make(commandId),
  threadId: ThreadId.make(threadId),
  selection: { mode: { option } },
  runtimeMode: option === "bypassPermissions" ? "full-access" : "approval-required",
  interactionMode: option === "plan" ? "plan" : "default",
  ...extra,
});

describe("decider — child access source", () => {
  it("stamps `user` only for a user change of a child's access", async () => {
    const model = await family();
    const [raised] = await decide(model, providerModes("user-1", "child", "bypassPermissions"));
    expect(raised?.payload).toMatchObject({ accessSource: "user" });
    // A Chat/Plan toggle keeps the access option, so the child keeps following.
    const [planned] = await decide(
      model,
      providerModes("user-2", "child", "plan", {
        selection: { mode: { option: "plan", base: "default" } },
      }),
    );
    expect(planned?.payload).not.toHaveProperty("accessSource");
    // Root threads and server-issued commands never stamp.
    const [root] = await decide(model, providerModes("user-3", "parent", "bypassPermissions"));
    expect(root?.payload).not.toHaveProperty("accessSource");
    const [server] = await decide(
      model,
      providerModes("server:agent-mode-observed:1", "child", "bypassPermissions"),
    );
    expect(server?.payload).not.toHaveProperty("accessSource");
  });

  it("stamps `user` on a pending raise and `parent` on a sync", async () => {
    const model = await family();
    const [pending] = await decide(
      model,
      providerModes("user-4", "child", "default", {
        pendingSelection: { mode: { option: "bypassPermissions" } },
      }),
    );
    expect(pending?.payload).toMatchObject({ accessSource: "user" });
    const [synced] = await decide(
      model,
      providerModes("server:access-sync:event-1:child", "child", "bypassPermissions"),
    );
    expect(synced?.payload).toMatchObject({ accessSource: "parent" });
    const [legacy] = await decide(model, {
      type: "thread.runtime-mode.set",
      commandId: CommandId.make("user-5"),
      threadId: ThreadId.make("child"),
      runtimeMode: "full-access",
    });
    expect(legacy?.payload).toMatchObject({ accessSource: "user" });
  });

  it("projects the follow flag and leaves it alone for older events", async () => {
    const model = await project([
      created("parent"),
      created("child", { parentThread: parentRef }),
      event("child", "thread.runtime-mode-set", {
        runtimeMode: "full-access",
        updatedAt: createdAt,
      }),
    ]);
    expect(
      model.threads.find((thread) => thread.id === "child")?.accessFollowsParent,
    ).toBeUndefined();
    const unlinked = await project([
      created("parent"),
      created("child", { parentThread: parentRef }),
      event("child", "thread.provider-modes-set", {
        selection: { mode: { option: "bypassPermissions" } },
        runtimeMode: "full-access",
        interactionMode: "default",
        accessSource: "user",
        updatedAt: createdAt,
      }),
    ]);
    const child = unlinked.threads.find((thread) => thread.id === "child");
    expect(child).toMatchObject({ accessFollowsParent: false, runtimeMode: "full-access" });
    const [relinked] = await decide(unlinked, {
      type: "thread.access.follow-parent",
      commandId: CommandId.make("user-6"),
      threadId: ThreadId.make("child"),
    });
    // Follow parent keeps the child's level; the sync reactor applies the parent's.
    expect(relinked).toMatchObject({
      type: "thread.runtime-mode-set",
      payload: { runtimeMode: "full-access", accessSource: "parent" },
    });
    const next = await Effect.runPromise(
      projectEvent(unlinked, { ...relinked!, sequence: 99 } as never),
    );
    expect(next.threads.find((thread) => thread.id === "child")).toMatchObject({
      accessFollowsParent: true,
      providerModeSelection: { mode: { option: "bypassPermissions" } },
    });
  });

  it("rejects Follow parent without a live parent", async () => {
    const model = await family();
    await expect(
      decide(model, {
        type: "thread.access.follow-parent",
        commandId: CommandId.make("user-7"),
        threadId: ThreadId.make("parent"),
      }),
    ).rejects.toThrow("no parent thread to follow");
  });
});
