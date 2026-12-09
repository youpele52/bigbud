import { CommandId, EventId, type ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import type { OrchestrationCommand } from "@bigbud/contracts/orchestration/orchestration.commands.ts";
import { OrchestrationDispatchCommandError } from "@bigbud/contracts/orchestration/orchestration.rpc.ts";
import { Effect } from "effect";

import type { CommandAdmissionError } from "../command-admission/CommandAdmission.ts";
import type {
  CommandGatewayShape,
  CommandGatewaySource,
} from "../command-gateway/Services/CommandGateway.ts";
import type { OrchestrationEngineShape } from "../orchestration/Services/OrchestrationEngine.ts";
import type { ProviderValidationError } from "../provider/Errors.ts";
import type { OrchestrationBootstrapRecipeRepositoryShape } from "../persistence/Services/OrchestrationBootstrapRecipes.ts";
import type { ProjectSetupScriptRunnerShape } from "../project/Services/ProjectSetupScriptRunner.ts";
import type {
  ServerRuntimeStartupError,
  ServerRuntimeStartupShape,
} from "../startup/serverRuntimeStartup.ts";
import { makeDispatchBootstrapThreadCommand } from "./wsBootstrap.ts";
import type { BootstrapGit } from "./wsBootstrap.worktree.ts";
import type { BootstrapCommandLock } from "./wsBootstrap.lock.ts";
import type { BootstrapWorktreeIdentity } from "./wsBootstrap.ts";
import { toDispatchCommandError } from "./wsDispatchCommandError.ts";
import { findMatchingBootstrapSubmissionRecipe } from "./wsBootstrap.submissionRecipe.ts";
import { stripPublicProvenance } from "./wsRpcContext.commandProvenance.ts";

type PublicDispatchSource = Extract<CommandGatewaySource, "desktop" | "mobile" | "automation">;
type DispatchSource = PublicDispatchSource | "internal";

export function makeWsRpcCommandDispatch(input: {
  readonly orchestrationEngine: OrchestrationEngineShape;
  readonly commandGateway: CommandGatewayShape;
  readonly startup: ServerRuntimeStartupShape;
  readonly git: BootstrapGit;
  readonly projectSetupScriptRunner: ProjectSetupScriptRunnerShape;
  readonly refreshGitStatus: (cwd: string) => Effect.Effect<void>;
  readonly withBootstrapCommandLock: BootstrapCommandLock;
  readonly resolveBootstrapWorktreeIdentity: (input: {
    readonly parentCommandId: CommandId;
    readonly projectCwd: string;
    readonly branch: string;
    readonly executionTargetId?: string;
  }) => BootstrapWorktreeIdentity | null;
  readonly bootstrapRecipes: OrchestrationBootstrapRecipeRepositoryShape;
  readonly validateNextTurnWorkspace?: (
    command: OrchestrationCommand,
  ) => Effect.Effect<void, ProviderValidationError>;
}) {
  const serverCommandId = (parentOrTag: CommandId | string, tag?: string) =>
    CommandId.makeUnsafe(
      tag ? `server:${parentOrTag}:${tag}` : `server:${parentOrTag}:${crypto.randomUUID()}`,
    );

  const appendSetupScriptActivity = (activity: {
    readonly parentCommandId: CommandId;
    readonly threadId: ThreadId;
    readonly kind: "setup-script.requested" | "setup-script.started" | "setup-script.failed";
    readonly summary: string;
    readonly createdAt: string;
    readonly payload: Record<string, unknown>;
    readonly tone: "info" | "error";
  }) =>
    input.orchestrationEngine.dispatch({
      type: "thread.activity.append",
      commandId: serverCommandId(
        activity.parentCommandId,
        `setup-script-activity:${activity.kind}`,
      ),
      threadId: activity.threadId,
      activity: {
        id: EventId.makeUnsafe(crypto.randomUUID()),
        tone: activity.tone,
        kind: activity.kind,
        summary: activity.summary,
        payload: activity.payload,
        turnId: null,
        createdAt: activity.createdAt,
      },
      createdAt: activity.createdAt,
    });

  const dispatchBootstrapThreadCommand = makeDispatchBootstrapThreadCommand(
    input.orchestrationEngine,
    input.git,
    input.projectSetupScriptRunner,
    input.refreshGitStatus,
    appendSetupScriptActivity,
    serverCommandId,
    input.withBootstrapCommandLock,
    input.resolveBootstrapWorktreeIdentity,
    input.bootstrapRecipes,
  );

  const dispatchNormalizedCommand = (
    command: OrchestrationCommand,
    source: DispatchSource = "desktop",
  ): Effect.Effect<
    { readonly sequence: number },
    OrchestrationDispatchCommandError | ServerRuntimeStartupError | CommandAdmissionError
  > => {
    const normalizedCommand = source === "internal" ? command : stripPublicProvenance(command);
    const dispatchEffect = Effect.gen(function* () {
      const validation = input.validateNextTurnWorkspace?.(normalizedCommand);
      if (validation) yield* validation;
      if (
        (normalizedCommand.type === "thread.turn.start" ||
          normalizedCommand.type === "thread.message.submit") &&
        normalizedCommand.bootstrap
      )
        return yield* dispatchBootstrapThreadCommand(normalizedCommand);
      // A retry must not evade the original recipe by removing bootstrap.
      if (normalizedCommand.type === "thread.message.submit") {
        yield* findMatchingBootstrapSubmissionRecipe({
          command: normalizedCommand,
          repository: input.bootstrapRecipes,
        });
      }
      return yield* input.commandGateway.dispatchNormalized({
        command: normalizedCommand,
        context: {
          actor: source === "internal" ? "server" : "authenticated-user",
          source,
          authorizationScope: source === "internal" ? "internal" : "authenticated-session",
        },
      });
    });

    const serializedEffect =
      normalizedCommand.type === "thread.message.submit" && !normalizedCommand.bootstrap
        ? input.withBootstrapCommandLock(normalizedCommand.commandId, dispatchEffect)
        : dispatchEffect;
    return input.startup
      .enqueueCommand(serializedEffect)
      .pipe(
        Effect.mapError((cause) =>
          toDispatchCommandError(cause, "Failed to dispatch orchestration command"),
        ),
      );
  };

  const dispatchInitialShellCommand = (
    normalizedCommand: Extract<OrchestrationCommand, { type: "thread.shell.run" }>,
  ): Effect.Effect<{ readonly sequence: number }, OrchestrationDispatchCommandError> =>
    normalizedCommand.bootstrap !== undefined
      ? dispatchBootstrapThreadCommand(normalizedCommand)
      : input.commandGateway.dispatchNormalized({
          command: normalizedCommand,
          context: {
            actor: "server",
            source: "internal",
            authorizationScope: "internal",
          },
        });

  return {
    dispatchBootstrapThreadCommand,
    dispatchInitialShellCommand,
    dispatchNormalizedCommand,
    serverCommandId,
  };
}
