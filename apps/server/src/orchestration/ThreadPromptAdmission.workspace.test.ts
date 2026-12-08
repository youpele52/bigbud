import { CommandId, MessageId, ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import type {
  OrchestrationQueuedPrompt,
  OrchestrationThread,
} from "@bigbud/contracts/orchestration/orchestration.thread.ts";
import type { NextTurnWorkspace } from "@bigbud/contracts/workspace/nextTurnWorkspace.ts";
import { expect, it } from "vitest";
import {
  queuedPromptMatchesCommand,
  queuedPromptToTurnStartCommand,
} from "./ThreadPromptAdmission.logic.ts";

import {
  compatibleQueuedPrefix,
  canNativelySteerQueuedPrefix,
} from "./QueuedPromptPolicy.logic.ts";

const selected: NextTurnWorkspace = {
  cwd: "/repo/worktrees/queued",
  name: "queued",
  branch: "queued-branch",
  repository: "/repo/.git",
  identity: "4:2",
  executionTargetId: "local",
};
const threadId = ThreadId.makeUnsafe("queued-workspace-thread");
const prompt: OrchestrationQueuedPrompt = {
  id: MessageId.makeUnsafe("queued-workspace-message"),
  text: "Run in the selected worktree",
  createdAt: "2026-12-08T12:00:00.000Z",
  nextTurnWorkspace: selected,
};
const thread = {
  id: threadId,
  activities: [],
  runtimeMode: "full-access",
  interactionMode: "default",
} as unknown as OrchestrationThread;

it("retains the workspace captured with a queued prompt when it is flushed later", () => {
  const command = queuedPromptToTurnStartCommand({
    prompt,
    thread,
    commandId: CommandId.makeUnsafe("queue-flush"),
    createdAt: "2026-12-08T12:01:00.000Z",
  });
  expect(command.nextTurnWorkspace).toEqual(selected);
});

it("keeps workspace-bound prompts separate and out of an already-running turn", () => {
  const other = {
    ...prompt,
    id: MessageId.makeUnsafe("other"),
    nextTurnWorkspace: { ...selected, cwd: "/repo/other" },
  };
  expect(compatibleQueuedPrefix([prompt, other])).toEqual([prompt]);
  expect(canNativelySteerQueuedPrefix([prompt])).toBe(false);
});

it("rejects replaying the same queued message ID with a different workspace", () => {
  expect(
    queuedPromptMatchesCommand(prompt, {
      type: "thread.turn.start",
      commandId: CommandId.makeUnsafe("retry"),
      threadId,
      message: {
        messageId: prompt.id,
        role: "user",
        text: prompt.text,
        attachments: [],
      },
      runtimeMode: "full-access",
      interactionMode: "default",
      nextTurnWorkspace: { ...selected, cwd: "/repo/worktrees/retargeted" },
      createdAt: prompt.createdAt,
    }),
  ).toBe(false);
});
