import { MessageId } from "@bigbud/contracts";
import { Effect } from "effect";
import { expect, it, vi } from "vitest";

import type { WorkspaceFallback } from "../../workspace-access/WorkspaceFallback.ts";
import { sendTurnForThread } from "./ProviderCommandReactorSessionOps.ts";
import {
  createdAt,
  makeSettingsHarness,
  threadId,
} from "./ProviderCommandReactorSessionOps.settings.test.helpers.ts";

const requestMessageId = MessageId.make("fallback-message");

function harnessWith(result: { notice: string } | null) {
  const harness = makeSettingsHarness();
  harness.updateThread({ pendingTurnStart: { messageId: requestMessageId } } as never);
  const dispatch = vi.fn((_command: unknown) => Effect.succeed({ sequence: 1 }));
  const run = vi.fn<WorkspaceFallback["run"]>(() => Effect.succeed(result) as never);
  const services = {
    ...harness.services,
    orchestrationEngine: { ...harness.services.orchestrationEngine, dispatch },
    workspaceFallback: { run },
  } as typeof harness.services;
  const send = () =>
    Effect.runPromise(
      sendTurnForThread(services)({
        threadId,
        createdAt,
        messageText: "Fix the editor in Atlas",
        requestMessageId,
      }),
    );
  return { harness, dispatch, run, send };
}

it("answers with the fallback notice and never starts or sends the provider turn", async () => {
  const { harness, dispatch, run, send } = harnessWith({ notice: "Started in Atlas." });
  await send();
  expect(run).toHaveBeenCalledWith(
    expect.objectContaining({ provider: "codex", requestMessageId }),
  );
  expect(harness.startSession).not.toHaveBeenCalled();
  expect(harness.sendTurn).not.toHaveBeenCalled();
  expect(dispatch).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "thread.message.assistant.complete",
      threadId,
      text: "Started in Atlas.",
    }),
  );
});

it("sends the turn unchanged when the fallback does not apply", async () => {
  const { harness, dispatch, send } = harnessWith(null);
  await send();
  expect(harness.sendTurn).toHaveBeenCalledTimes(1);
  expect(dispatch).not.toHaveBeenCalledWith(
    expect.objectContaining({ type: "thread.message.assistant.complete" }),
  );
});

it("never sends the turn when the notice can no longer be published", async () => {
  const { harness, dispatch, send } = harnessWith({ notice: "Started in Atlas." });
  harness.updateThread({ pendingTurnStart: { messageId: MessageId.make("newer") } } as never);
  await send();
  expect(harness.sendTurn).not.toHaveBeenCalled();
  expect(dispatch).not.toHaveBeenCalled();
});
