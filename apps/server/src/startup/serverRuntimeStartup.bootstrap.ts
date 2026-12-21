import {
  BUILT_IN_CHATS_PROJECT_ID,
  BUILT_IN_CHATS_PROJECT_TITLE,
  CommandId,
  DEFAULT_MODEL_BY_PROVIDER,
  ModelSelection,
  type HistoricalModelSelection,
  PROVIDER_KINDS,
  ProjectId,
  ThreadId,
} from "@bigbud/contracts";
import { newThreadProviderModes } from "@bigbud/shared/providerModes";
import { Effect, Option, Path, Schema } from "effect";

import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine";
import { ProjectionProjectRepository } from "../persistence/Services/ProjectionProjects.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery";
import { ProviderRegistry } from "../provider/Services/ProviderRegistry";
import { ServerConfig } from "./config";
import { resolveDefaultChatCwd, ServerSettingsService } from "../ws/serverSettings";

/** The one command that creates the built-in Chats project. */
export const BUILT_IN_CHATS_PROJECT_COMMAND_ID = CommandId.make(
  "server:bootstrap:built-in-chats-project",
);

/**
 * Resolve the default model selection for a newly bootstrapped project.
 *
 * Uses the first provider that is already ready in the current snapshot.
 * Falls back immediately to the first provider in PROVIDER_KINDS with its
 * static default model so startup never waits on optional provider probes.
 */
export const resolveBootstrapModelSelection = Effect.gen(function* () {
  const providerRegistry = yield* ProviderRegistry;
  const providers = yield* providerRegistry.getProviders;
  const provider = providers.find((candidate) => candidate.enabled && candidate.status === "ready");
  if (provider) {
    const model = provider.models[0]?.slug ?? DEFAULT_MODEL_BY_PROVIDER[provider.provider];
    return { provider: provider.provider, model } satisfies ModelSelection;
  }
  const fallbackProvider = PROVIDER_KINDS[0];
  return {
    provider: fallbackProvider,
    model: DEFAULT_MODEL_BY_PROVIDER[fallbackProvider],
  } satisfies ModelSelection;
});

export const autoBootstrapWelcome = Effect.gen(function* () {
  const serverConfig = yield* ServerConfig;
  const projectionReadModelQuery = yield* ProjectionSnapshotQuery;
  const orchestrationEngine = yield* OrchestrationEngineService;
  const projectRepository = yield* ProjectionProjectRepository;
  const path = yield* Path.Path;

  let bootstrapProjectId: ProjectId | undefined;
  let bootstrapThreadId: ThreadId | undefined;

  // The persisted projection, not the engine's startup read model: that model is windowed to
  // projects with an operational thread, so an idle Chats project is absent from it (O-6).
  const chatsProject = yield* projectRepository.getById({ projectId: BUILT_IN_CHATS_PROJECT_ID });
  if (Option.isNone(chatsProject)) {
    const createdAt = new Date(0).toISOString();
    yield* orchestrationEngine.dispatch({
      type: "project.create",
      // Fixed id and payload: a repeated dispatch replays its receipt instead of appending.
      commandId: BUILT_IN_CHATS_PROJECT_COMMAND_ID,
      projectId: BUILT_IN_CHATS_PROJECT_ID,
      title: BUILT_IN_CHATS_PROJECT_TITLE,
      workspaceRoot: null,
      defaultModelSelection: null,
      createdAt,
    });
  }

  if (serverConfig.autoBootstrapProjectFromCwd) {
    yield* Effect.gen(function* () {
      const existingProject = yield* projectionReadModelQuery.getActiveProjectByWorkspaceRoot(
        serverConfig.cwd,
      );
      let nextProjectId: ProjectId;
      let nextProjectDefaultModelSelection: HistoricalModelSelection;

      if (Option.isNone(existingProject)) {
        const createdAt = new Date().toISOString();
        nextProjectId = ProjectId.make(crypto.randomUUID());
        const bootstrapProjectTitle = path.basename(serverConfig.cwd) || "project";
        const bootstrapSelection = yield* resolveBootstrapModelSelection;
        nextProjectDefaultModelSelection = bootstrapSelection;
        yield* orchestrationEngine.dispatch({
          type: "project.create",
          commandId: CommandId.make(crypto.randomUUID()),
          projectId: nextProjectId,
          title: bootstrapProjectTitle,
          workspaceRoot: serverConfig.cwd,
          defaultModelSelection: bootstrapSelection,
          createdAt,
        });
      } else {
        nextProjectId = existingProject.value.id;
        nextProjectDefaultModelSelection =
          existingProject.value.defaultModelSelection ?? (yield* resolveBootstrapModelSelection);
      }

      const existingThreadId =
        yield* projectionReadModelQuery.getFirstActiveThreadIdByProjectId(nextProjectId);
      if (Option.isNone(existingThreadId)) {
        if (!Schema.is(ModelSelection)(nextProjectDefaultModelSelection)) {
          bootstrapProjectId = nextProjectId;
          return;
        }
        const createdAt = new Date().toISOString();
        const createdThreadId = ThreadId.make(crypto.randomUUID());
        const targetProject = Option.getOrUndefined(existingProject);
        yield* orchestrationEngine.dispatch({
          type: "thread.create",
          commandId: CommandId.make(crypto.randomUUID()),
          threadId: createdThreadId,
          projectId: nextProjectId,
          title: "New thread",
          ...(targetProject?.providerRuntimeExecutionTargetId
            ? {
                providerRuntimeExecutionTargetId: targetProject.providerRuntimeExecutionTargetId,
              }
            : {}),
          ...(targetProject?.workspaceExecutionTargetId
            ? {
                workspaceExecutionTargetId: targetProject.workspaceExecutionTargetId,
              }
            : {}),
          ...(targetProject?.executionTargetId
            ? { executionTargetId: targetProject.executionTargetId }
            : {}),
          modelSelection: nextProjectDefaultModelSelection,
          ...newThreadProviderModes(nextProjectDefaultModelSelection.provider, {
            providers: yield* (yield* ProviderRegistry).getProviders,
            settings: yield* (yield* ServerSettingsService).getSettings,
          }),
          branch: null,
          worktreePath: null,
          createdAt,
        });
        bootstrapProjectId = nextProjectId;
        bootstrapThreadId = createdThreadId;
      } else {
        bootstrapProjectId = nextProjectId;
        bootstrapThreadId = existingThreadId.value;
      }
    });
  }

  const segments = serverConfig.cwd.split(/[/\\]/).filter(Boolean);
  const projectName = segments[segments.length - 1] ?? "project";

  const serverSettings = yield* ServerSettingsService;
  const settings = yield* serverSettings.getSettings;
  const defaultChatCwd = resolveDefaultChatCwd(settings);

  return {
    cwd: serverConfig.cwd,
    projectName,
    defaultChatCwd,
    ...(bootstrapProjectId ? { bootstrapProjectId } : {}),
    ...(bootstrapThreadId ? { bootstrapThreadId } : {}),
  } as const;
});
