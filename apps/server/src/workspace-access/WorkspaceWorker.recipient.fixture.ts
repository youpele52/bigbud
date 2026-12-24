import { CommandId, ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { Effect } from "effect";
import {
  getOrchestrationThread,
  type OrchestrationEngineShape,
} from "../orchestration/Services/OrchestrationEngine.ts";
import {
  otherProjectId,
  unrelatedId as callerId,
  withDormantThreads,
} from "../orchestration-tools/ThreadOrchestrationTools.restart.fixture.ts";
export const recipientId = ThreadId.make("12345678-9abc-4def-8123-456789abcdef");
export const model = "gpt-recipient";
export async function withRecipient(run: (engine: OrchestrationEngineShape) => Promise<void>) {
  await withDormantThreads({ provider: "codex", foreign: true }, async ({ engine, runtime }) => {
    await runtime.runPromise(
      engine.dispatch({
        type: "thread.create",
        commandId: CommandId.make("seed-recipient"),
        threadId: recipientId,
        projectId: otherProjectId,
        title: "Existing",
        purpose: "standard",
        interactionMode: "default",
        runtimeMode: "full-access",
        modelSelection: { provider: "codex", model },
        branch: null,
        worktreePath: null,
        createdAt: "2026-01-01T00:00:00.000Z",
      }),
    );
    await run({
      ...engine,
      getThread: (id, level) =>
        getOrchestrationThread(engine, id, level).pipe(
          Effect.map((t) =>
            t && id === callerId
              ? Object.assign({}, t, { runtimeMode: "approval-required" as const })
              : t,
          ),
        ),
    });
  });
}
