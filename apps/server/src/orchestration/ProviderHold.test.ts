import {
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  MessageId,
  type ProviderKind,
} from "@bigbud/contracts";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { decideThreadQueueCommand } from "./deciderThreads.turn.queue.ts";
import { now, readModel, threadId } from "./deciderThreads.turn.queue.test.helpers.ts";
import { decideThreadTurnStartCommand } from "./deciderThreads.turn.start.ts";
import { ProviderHold } from "./ProviderHold.ts";

const holding = (provider: ProviderKind) =>
  Effect.provideService(ProviderHold, (candidate: ProviderKind) => candidate === provider);
const start = (model?: { provider: "claudeAgent"; model: string }) => ({
  type: "thread.turn.start" as const,
  commandId: CommandId.make("start"),
  threadId,
  message: {
    messageId: MessageId.make("message"),
    role: "user" as const,
    text: "hello",
    attachments: [],
  },
  ...(model ? { modelSelection: model } : {}),
  runtimeMode: "full-access" as const,
  interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
  createdAt: now,
});
const types = async (events: Promise<unknown>) =>
  [await events].flat().map((event) => (event as { type: string }).type);

describe("messages while a tool is being updated", () => {
  it("queues a turn on the held provider and starts one on any other", async () => {
    const decide = (provider: ProviderKind) =>
      types(
        Effect.runPromise(
          decideThreadTurnStartCommand({ command: start(), readModel: readModel() }).pipe(
            holding(provider),
          ),
        ),
      );
    expect(await decide("codex")).not.toContain("thread.turn-start-requested");
    expect(await decide("codex")).toContain("thread.prompt-queued");
    expect(await decide("claudeAgent")).toContain("thread.turn-start-requested");
  });

  it("goes by the model picked for the message, not the thread's own", async () => {
    const decide = (provider: ProviderKind) =>
      types(
        Effect.runPromise(
          decideThreadTurnStartCommand({
            command: start({ provider: "claudeAgent", model: "sonnet" }),
            readModel: readModel(),
          }).pipe(holding(provider)),
        ),
      );
    expect(await decide("claudeAgent")).not.toContain("thread.turn-start-requested");
    expect(await decide("codex")).toContain("thread.turn-start-requested");
  });

  it("refuses Send now with the reason, and sends once the update ended", async () => {
    const prompt = { id: MessageId.make("queued"), text: "later", createdAt: now };
    const flush = decideThreadQueueCommand({
      command: {
        type: "thread.queued-prompt.flush" as const,
        commandId: CommandId.make("flush"),
        threadId,
        messageIds: [prompt.id],
        messageId: MessageId.make("released"),
        userRelease: true,
        createdAt: now,
      },
      readModel: readModel({ queuedPrompts: [prompt], queueHold: true }),
    });
    await expect(Effect.runPromise(flush.pipe(holding("codex")))).rejects.toMatchObject({
      code: "queue_tool_updating",
    });
    expect(await types(Effect.runPromise(flush))).toContain("thread.turn-start-requested");
  });
});
