import { CommandId } from "@bigbud/contracts";
import { Effect } from "effect";
import { expect, it, vi } from "vitest";

import { operation } from "../QueuedPromptPolicy.test.helpers.ts";
import {
  asThreadId,
  createHarness,
  registerProviderRuntimeIngestionTestCleanup,
  waitForThread,
} from "./ProviderRuntimeIngestion.test.helpers.ts";

registerProviderRuntimeIngestionTestCleanup();

const at = "2026-08-01T00:00:00.000Z";
const threadId = asThreadId("thread-1");

it("does not reconcile a failed idle thread because of a finished operation", async () => {
  const harness = await createHarness();
  const setOperation = (state: "requested" | "completed", id: string) =>
    Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.turn-control.set",
        commandId: CommandId.make(id),
        threadId,
        operation: operation({ state, reservedPromptIds: [], sessionEpoch: 0 }),
        createdAt: at,
      }),
    );
  await setOperation("requested", "operation-requested");
  await setOperation("completed", "operation-completed");
  await Effect.runPromise(
    harness.engine.dispatch({
      type: "thread.session.set",
      commandId: CommandId.make("session-failed"),
      threadId,
      session: {
        threadId,
        status: "error",
        providerName: "codex",
        runtimeMode: "approval-required",
        activeTurnId: null,
        reason: "provider-turn-start",
        lastError: "The turn could not start",
        updatedAt: at,
      },
      createdAt: at,
    }),
  );
  await waitForThread(harness.engine, (thread) => thread.session?.status === "error");

  const dispatch = vi.spyOn(harness.engine, "dispatch");
  // Passes run every 5 s. The live session is "ready", so a pass that selected this thread would replace the error.
  await new Promise((resolve) => setTimeout(resolve, 6_000));
  expect(dispatch).not.toHaveBeenCalled();
  const thread = await waitForThread(harness.engine, () => true);
  expect(thread.pendingTurnControlOperation?.state).toBe("completed");
  expect(thread.session).toMatchObject({ status: "error", lastError: "The turn could not start" });
}, 15_000);
