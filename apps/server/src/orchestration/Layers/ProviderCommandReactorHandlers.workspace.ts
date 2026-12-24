import { Effect, Option } from "effect";
import { ToolUpdateGate } from "../../command-admission/ToolUpdateGate.ts";
import { makeThreadDelegationRepository } from "../../persistence/Layers/ThreadDelegations.ts";
import { OrchestrationEventStore } from "../../persistence/Services/OrchestrationEventStore.ts";
import { ProjectionThreadWatchRepository } from "../../persistence/Services/ProjectionThreadWatches.ts";
import { makeWorkspaceFallback } from "../../workspace-access/WorkspaceFallback.ts";
import { readTurnCoordinator } from "../../workspace-access/WorkspaceTurnRuntime.ts";
import { ServerSettingsService } from "../../ws/serverSettings.ts";
import { OrchestrationEngineService } from "../Services/OrchestrationEngine.ts";

// Workspace services for turn dispatch. The capability fallback needs the coordinator's
// catalog resolver and the event store; without either, sends keep today's behavior.
export const readWorkspaceSessionServices = Effect.gen(function* () {
  const engine = yield* OrchestrationEngineService;
  const watches = yield* ProjectionThreadWatchRepository;
  const settings = yield* ServerSettingsService;
  const workspaceCoordinator = yield* readTurnCoordinator;
  const threadDelegationRepository = yield* makeThreadDelegationRepository;
  const events = Option.getOrUndefined(yield* Effect.serviceOption(OrchestrationEventStore));
  const resolver = workspaceCoordinator?.resolver;
  const toolUpdates = Option.getOrUndefined(yield* Effect.serviceOption(ToolUpdateGate));
  return {
    ...(toolUpdates ? { toolUpdates } : {}),
    workspaceCoordinator,
    threadDelegationRepository,
    ...(resolver && events
      ? {
          workspaceFallback: makeWorkspaceFallback({
            engine,
            delegations: threadDelegationRepository,
            watches,
            events,
            resolver,
            settings,
          }),
        }
      : {}),
  };
});
