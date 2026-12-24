import { CommandId } from "@bigbud/contracts";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { ProviderAdapterProcessError } from "../../provider/Errors.ts";
import { ANTIGRAVITY_RESUME_FAILED_DETAIL } from "../../provider/Layers/Antigravity/Adapter.helpers.ts";
import {
  createHarness,
  registerProviderCommandReactorTestCleanup,
  waitFor,
} from "./ProviderCommandReactor.test.helpers.ts";
import {
  completeFirstTurn,
  dispatchTurn,
  failures,
  type Harness,
  recoveries,
  sendInput,
  sessionDead,
  settle,
  startInput,
  THREAD,
} from "./ProviderCommandReactor.sessionRecovery.test.helpers.ts";

/** Antigravity leaves `sessionRecovery` undeclared, as the harness does by default. */
const antigravityHarness = () =>
  createHarness({ threadModelSelection: { provider: "antigravity", model: "default" } });

/** What the adapter returns when `session/resume` fails (D5): its own process is already gone. */
const resumeFailed = (harness: Harness) =>
  harness.stopSession({ threadId: THREAD }).pipe(
    Effect.ignore,
    Effect.andThen(
      Effect.fail(
        new ProviderAdapterProcessError({
          provider: "antigravity",
          threadId: THREAD,
          detail: `${ANTIGRAVITY_RESUME_FAILED_DETAIL} (Failed to read session native-1)`,
          failureClass: "session-dead",
        }),
      ),
    ),
  );

const setRuntimeMode = (harness: Harness, id: string) =>
  Effect.runPromise(
    harness.engine.dispatch({
      type: "thread.runtime-mode.set",
      commandId: CommandId.make(`cmd-runtime-mode-${id}`),
      threadId: THREAD,
      runtimeMode: "full-access",
      createdAt: new Date(Date.now() + 800).toISOString(),
    }),
  );

const threadSession = async (harness: Harness) =>
  (await Effect.runPromise(harness.engine.getReadModel())).threads.find(
    (thread) => thread.id === THREAD,
  )?.session;

describe("ProviderCommandReactor with Antigravity", () => {
  registerProviderCommandReactorTestCleanup();

  it("restarts with the resume cursor on an access-mode change and keeps native context", async () => {
    const harness = await antigravityHarness();
    await completeFirstTurn(harness, "antigravity");
    await setRuntimeMode(harness, "resume");
    await waitFor(() => harness.startSession.mock.calls.length === 2);
    expect(startInput(harness, 1)).toMatchObject({
      resumeCursor: { opaque: "resume-1" },
      runtimeMode: "full-access",
    });

    await dispatchTurn(harness, "second", "second question");
    await settle(harness, 2);
    // The resumed native session already holds the context: no transcript replay.
    expect(sendInput(harness, 1)).not.toContain("Transcript context:");
  });

  it("fails the mode change on a resume failure, restores the session, then replays", async () => {
    const harness = await antigravityHarness();
    await completeFirstTurn(harness, "antigravity");
    const before = await threadSession(harness);
    harness.startSession.mockImplementationOnce((() => resumeFailed(harness)) as never);
    await setRuntimeMode(harness, "resume-fails");
    await waitFor(() => harness.startSession.mock.calls.length === 2);
    await waitFor(async () => (await threadSession(harness))?.status === before?.status);
    expect((await threadSession(harness))?.runtimeMode).toBe(before?.runtimeMode);

    await dispatchTurn(harness, "second", "second question");
    await settle(harness, 2);
    expect(await failures(harness)).toEqual([]);
    expect(startInput(harness, 2)?.resumeCursor).toBeUndefined();
    expect(sendInput(harness, 1)).toContain("Transcript context:");
    expect(sendInput(harness, 1)).toContain("ASSISTANT:\nfirst answer");
  });

  it("runs one fresh replay with a recovery activity when resume fails at turn start", async () => {
    const harness = await antigravityHarness();
    await completeFirstTurn(harness, "antigravity");
    harness.sendTurn.mockImplementationOnce(sessionDead as never);
    harness.startSession.mockImplementationOnce((() => resumeFailed(harness)) as never);
    await dispatchTurn(harness, "second", "second question");
    await settle(harness, 3);

    expect(await failures(harness)).toEqual([]);
    expect(startInput(harness, 1)?.resumeCursor).toEqual({ opaque: "resume-1" });
    const steps = await recoveries(harness);
    expect(steps).toContainEqual(expect.objectContaining({ step: "revive", outcome: "failed" }));
    expect(
      steps.filter((entry) => entry.step === "fresh-replay" && entry.outcome === "succeeded"),
    ).toHaveLength(1);
    expect(harness.sendTurn.mock.calls).toHaveLength(3);
    expect(sendInput(harness, 2)).toContain("Transcript context:");
  });
});
