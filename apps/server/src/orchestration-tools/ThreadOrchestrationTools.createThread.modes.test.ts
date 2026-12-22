import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { createThreadViaOrchestration } from "./ThreadOrchestrationTools.createThread.ts";
import {
  callerThread,
  callerThreadId,
  makeSystem,
  sourceMessageId,
} from "./ThreadOrchestrationTools.createThread.test.helpers.ts";

const delegate = async (parent: Parameters<typeof makeSystem>[0]) => {
  const system = makeSystem(parent);
  await Effect.runPromise(
    createThreadViaOrchestration({
      orchestrationEngine: system.engine,
      threadDelegationRepository: system.repository,
      projectionThreadWatchRepository: system.projectionThreadWatchRepository,
      callerThreadId,
      sourceMessageId,
      invocationId: "modes",
      title: "Child",
      task: "Do the work",
      watchForCompletion: false,
    }),
  );
  const commands = system.dispatch.mock.calls.map(
    ([command]) => command as Record<string, unknown>,
  );
  return {
    create: commands.find((command) => command.type === "thread.create"),
    turn: commands.find((command) => command.type === "thread.turn.start"),
  };
};

describe("create_thread child modes", () => {
  it("starts at the provider's default Chat mode with the planning parent's access", async () => {
    const { create, turn } = await delegate({
      ...callerThread,
      modelSelection: { provider: "claudeAgent", model: "claude-sonnet-4-6" },
      runtimeMode: "full-access",
      interactionMode: "plan",
      providerModeSelection: { mode: { option: "plan", base: "bypassPermissions" } },
    } as never);
    const modes = {
      runtimeMode: "full-access",
      interactionMode: "default",
      providerModeSelection: { mode: { option: "bypassPermissions" } },
    };
    expect(create).toMatchObject(modes);
    expect(turn).toMatchObject(modes);
  });

  it("keeps a native Mode group at its default and copies the parent's permissions", async () => {
    const { create, turn } = await delegate({
      ...callerThread,
      runtimeMode: "approval-required",
      interactionMode: "plan",
      providerModeSelection: { mode: { option: "plan" }, permissions: { option: ":read-only" } },
    } as never);
    const modes = {
      runtimeMode: "approval-required",
      interactionMode: "default",
      providerModeSelection: { mode: { option: "default" }, permissions: { option: ":read-only" } },
    };
    expect(create).toMatchObject(modes);
    expect(turn).toMatchObject(modes);
  });

  it("copies the parent's confirmed access while a mode change is still pending", async () => {
    const { create, turn } = await delegate({
      ...callerThread,
      modelSelection: { provider: "claudeAgent", model: "claude-sonnet-4-6" },
      runtimeMode: "auto-accept-edits",
      interactionMode: "default",
      providerModeSelection: { mode: { option: "auto" } },
      pendingSelection: { mode: { option: "bypassPermissions" } },
    } as never);
    // The confirmed "auto" option, not the legacy level's "acceptEdits" nor the pending request.
    const modes = {
      runtimeMode: "auto-accept-edits",
      interactionMode: "default",
      providerModeSelection: { mode: { option: "auto" } },
    };
    expect(create).toMatchObject(modes);
    expect(turn).toMatchObject(modes);
  });
});
