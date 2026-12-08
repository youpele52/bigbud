import type { OrchestrationCommand } from "@bigbud/contracts/orchestration/orchestration.commands.ts";
import { Effect } from "effect";
import { ProviderValidationError } from "../provider/Errors.ts";
import type { GitCoreShape } from "../git/Services/GitCore.ts";
import type { OrchestrationEngineShape } from "../orchestration/Services/OrchestrationEngine.ts";
import { resolveDispatchWorkspace } from "../orchestration/Layers/ProviderCommandReactorSessionOps.workspace.ts";

export const validateNextTurnWorkspaceSubmission = Effect.fn("validateNextTurnWorkspaceSubmission")(
  function* (input: {
    readonly command: OrchestrationCommand;
    readonly engine: OrchestrationEngineShape;
    readonly git: GitCoreShape;
  }) {
    if (
      input.command.type !== "thread.turn.start" &&
      input.command.type !== "thread.message.submit"
    )
      return;
    const command = input.command;
    if (!command.nextTurnWorkspace || command.bootstrap) return;
    const readModel = yield* input.engine.getReadModel();
    const thread = readModel.threads.find((entry) => entry.id === command.threadId);
    if (!thread) {
      return yield* new ProviderValidationError({
        operation: "thread.turn.start",
        issue: "The chat is unavailable. Your draft was not submitted; refresh and retry.",
      });
    }
    const project = readModel.projects.find((entry) => entry.id === thread.projectId);
    const selected = yield* resolveDispatchWorkspace({
      git: input.git,
      thread,
      project,
      selected: command.nextTurnWorkspace,
    });
    if (!selected) {
      return yield* new ProviderValidationError({
        operation: "thread.turn.start",
        issue:
          "The selected workspace could not be verified. Your draft was not submitted; refresh and retry.",
      });
    }
  },
);
