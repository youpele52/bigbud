/**
 * The next baseline after sealing must verify by replay when the real engine and its deletion
 * pipeline produced the rows, together with what the server writes without an event.
 */
import {
  ApprovalRequestId,
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  EventId,
  MessageId,
  type ModelSelection,
  type OrchestrationCommand,
  type ProviderKind,
  ThreadId,
  TurnId,
} from "@bigbud/contracts";
import { Effect } from "effect";
import { expect, it } from "vitest";

import { writeTerminalRecency } from "../../terminal/activity/terminalActivity.sql.ts";
import { latestBaselineDetail } from "./ProjectionPipeline.baseline.seal.test.helpers.ts";
import {
  asProjectId,
  createHarness,
  registerProviderCommandReactorTestCleanup,
  waitFor,
} from "./ProviderCommandReactor.test.helpers.ts";

registerProviderCommandReactorTestCleanup();

const at = "2026-12-22T00:00:00.000Z";

it("verifies by replay after turns, an approval, terminal use, an archive and a deletion", async () => {
  const harness = await createHarness();
  let commands = 0;
  const dispatch = (command: Record<string, unknown>) =>
    Effect.runPromise(
      harness.engine.dispatch({
        commandId: CommandId.make(`engine-baseline-${(commands += 1)}`),
        createdAt: at,
        ...command,
      } as unknown as OrchestrationCommand),
    );
  const requestBaseline = async () => {
    await harness.drain();
    await Effect.runPromise(harness.projectionPipeline.backfillUsageContributions);
    const { sequence } = await dispatch({
      type: "project.meta.update",
      projectId: asProjectId("project-1"),
      title: `Renamed ${commands}`,
    });
    await Effect.runPromise(
      harness.projectionPipeline.ensureVerifiedBaselineThroughWithoutCompaction!(sequence),
    );
    return Effect.runPromise(latestBaselineDetail(harness.sql));
  };
  expect(await requestBaseline()).toBe("sealed");

  const runTurn = async (provider: ProviderKind, model: string) => {
    const threadId = ThreadId.make(`engine-${provider}`);
    const turnId = TurnId.make(`turn-${provider}`);
    const requestId = ApprovalRequestId.make(`approval-${provider}`);
    const modelSelection = { provider, model } as ModelSelection;
    const session = (status: "running" | "ready") => ({
      type: "thread.session.set",
      threadId,
      session: {
        threadId,
        status,
        providerName: provider,
        runtimeMode: "approval-required",
        activeTurnId: status === "running" ? turnId : null,
        lastError: null,
        updatedAt: at,
      },
    });
    const activity = (kind: string, tone: string) => ({
      type: "thread.activity.append",
      threadId,
      activity: {
        id: EventId.make(`${kind}-${provider}`),
        tone,
        kind,
        summary: kind,
        payload: { requestId, requestKind: "command" },
        turnId,
        createdAt: at,
      },
    });
    const assistant = { threadId, messageId: MessageId.make(`assistant-${provider}`), turnId };
    await dispatch({
      type: "thread.create",
      threadId,
      projectId: asProjectId("project-1"),
      title: provider,
      modelSelection,
      interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
      runtimeMode: "approval-required",
      branch: null,
      worktreePath: null,
    });
    await dispatch({
      type: "thread.turn.start",
      threadId,
      message: {
        messageId: MessageId.make(`user-${provider}`),
        role: "user",
        text: "Go",
        attachments: [],
      },
      interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
      runtimeMode: "approval-required",
    });
    await harness.drain();
    await dispatch(session("running"));
    await dispatch(activity("approval.requested", "approval"));
    await dispatch({ type: "thread.approval.respond", threadId, requestId, decision: "accept" });
    await harness.drain();
    await dispatch(activity("approval.resolved", "approval"));
    await dispatch({ type: "thread.message.assistant.delta", ...assistant, delta: "Done" });
    await dispatch({ type: "thread.message.assistant.complete", ...assistant });
    await dispatch(session("ready"));
    expect(
      await Effect.runPromise(
        writeTerminalRecency(harness.sql, threadId, new Date().toISOString()),
      ),
    ).toBe(true);
    return threadId;
  };
  const archived = await runTurn("codex", "gpt-5-codex");
  const deleted = await runTurn("claudeAgent", "claude-sonnet-4-6");
  await dispatch({ type: "thread.archive", threadId: archived });
  await dispatch({ type: "thread.session.stop", threadId: deleted });
  await harness.drain();
  await dispatch({ type: "thread.delete", threadId: deleted });
  await waitFor(async () => {
    const { threads } = await Effect.runPromise(harness.engine.getReadModel());
    const thread = threads.find((candidate) => candidate.id === deleted);
    return thread === undefined || thread.deletedAt !== null;
  }, 10_000);

  expect(await requestBaseline()).toBe("replayed");
});
