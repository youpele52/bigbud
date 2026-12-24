import { CommandId, MessageId, ThreadId, TurnId } from "@bigbud/contracts";
import { describe, expect, it } from "vitest";

import {
  buildSendNowFlushCommand,
  buildSendNowInterruptCommand,
} from "./ChatView.promptQueue.logic";

describe("Send now interrupt intent", () => {
  it("requests one durable settlement followed by queued-prefix flushing", () => {
    expect(
      buildSendNowInterruptCommand({
        threadId: ThreadId.make("thread-1"),
        turnId: TurnId.make("turn-1"),
        commandId: CommandId.make("command-1"),
        queuedPromptIds: [],
        createdAt: "2026-08-11T00:00:00.000Z",
      }),
    ).toEqual({
      type: "thread.turn.interrupt",
      commandId: "command-1",
      threadId: "thread-1",
      turnId: "turn-1",
      queuedPromptIdsAfterSettlement: [],
      createdAt: "2026-08-11T00:00:00.000Z",
    });
  });
});

describe("Send now on an idle thread", () => {
  it("is the user's release, so it also sends a held queue", () => {
    expect(
      buildSendNowFlushCommand({
        threadId: ThreadId.make("thread-1"),
        commandId: CommandId.make("command-1"),
        messageIds: [MessageId.make("held")],
        messageId: MessageId.make("combined"),
        createdAt: "2026-08-11T00:00:00.000Z",
      }),
    ).toEqual({
      type: "thread.queued-prompt.flush",
      commandId: "command-1",
      threadId: "thread-1",
      messageIds: ["held"],
      messageId: "combined",
      userRelease: true,
      expectedTurnId: null,
      expectedSessionEpoch: 0,
      createdAt: "2026-08-11T00:00:00.000Z",
    });
  });
});

it("captures observed turn, queue incarnation, and settings in one immutable request", () => {
  const input = {
    threadId: ThreadId.make("thread"),
    commandId: CommandId.make("release"),
    messageId: MessageId.make("combined"),
    messageIds: [MessageId.make("one")],
    createdAt: "2026-10-28T12:00:00.000Z",
    expectedTurnId: TurnId.make("turn"),
    expectedSessionEpoch: 4,
    promptVersions: [
      {
        id: MessageId.make("one"),
        createdAt: "2026-10-28T11:00:00.000Z",
        alreadySent: false,
      },
    ],
    releaseSettings: { runtimeMode: "full-access" as const, interactionMode: "default" as const },
  };
  expect(buildSendNowFlushCommand(input)).toMatchObject(input);
  const captured = buildSendNowFlushCommand(input);
  input.messageIds.push(MessageId.make("later"));
  expect(captured.messageIds).toEqual(["one"]);
});
