import {
  LOCAL_EXECUTION_TARGET_ID,
  type ProviderRuntimeEvent,
  type ProviderSendTurnInput,
  type ProviderSession,
  ThreadId,
  TurnId,
} from "@bigbud/contracts";
import type { SessionEvent } from "@microsoft/copilot-sdk";
import { Effect } from "effect";

import { isLocalProviderRuntimeTarget } from "../../../provider-runtime/providerRuntimeTarget.ts";
import { isRemoteWorkspaceTarget } from "../../../workspace-target/workspaceTarget.ts";
import { getThreadOrchestrationToolDispatcher } from "../../../orchestration-tools/ThreadOrchestrationToolDispatcher.ts";
import { createCopilotOrchestrationToolSurface } from "./Adapter.session.orchestrationTools.ts";
import { migrateBundledCopilotConfig } from "./ConfigMigration.ts";
import {
  ProviderAdapterProcessError,
  ProviderAdapterSessionNotFoundError,
  ProviderAdapterValidationError,
} from "../../Errors.ts";
import { getProviderCapabilities } from "../../providerCapabilities.ts";
import { resolveProviderExecutionContext } from "../../providerExecutionContext.ts";
import { type CopilotAdapterShape } from "../../Services/Copilot/Adapter.ts";
import { createCopilotRemoteWorkspaceBridge } from "./CopilotRemoteWorkspaceBridge.ts";
import type { CopilotSessionOptions, CopilotSessionOverrides } from "./Adapter.session.config.ts";
import {
  PROVIDER,
  type ActiveCopilotSession,
  type CopilotAdapterLiveOptions,
  type PendingApprovalRequest,
  type PendingUserInputRequest,
  isSessionNotFoundError,
  toMessage,
} from "./Adapter.types.ts";
import { createLeasedCopilotClient } from "./Runtime.client.ts";

export interface SessionOpsDeps {
  readonly sessions: Map<ThreadId, ActiveCopilotSession>;
  readonly serverConfig: {
    readonly attachmentsDir: string;
    readonly stateDir: string;
    readonly port: number;
    readonly host: string | undefined;
  };
  readonly serverSettings: {
    readonly getSettings: Effect.Effect<
      {
        readonly providers: {
          readonly copilot: { readonly binaryPath: string };
        };
      },
      Error
    >;
  };
  readonly options: CopilotAdapterLiveOptions | undefined;
  readonly emit: (events: ReadonlyArray<ProviderRuntimeEvent>) => Effect.Effect<void>;
  // biome-ignore lint/suspicious/noExplicitAny: wide type used intentionally to avoid generic function assignment errors
  readonly makeSyntheticEvent: (
    threadId: ThreadId,
    type: string,
    payload: any,
    extra?: { turnId?: TurnId; itemId?: string; requestId?: string },
  ) => Effect.Effect<ProviderRuntimeEvent>;
  readonly buildSessionConfig: (
    input: {
      threadId: ThreadId;
      runtimeMode: ProviderSession["runtimeMode"];
      cwd?: string;
      modelSelection?: ProviderSendTurnInput["modelSelection"] | ProviderSession["resumeCursor"];
      sessionConfigOverrides?: CopilotSessionOverrides;
    },
    pendingApprovals: Map<string, PendingApprovalRequest>,
    pendingUserInputs: Map<string, PendingUserInputRequest>,
    activeTurnId: () => TurnId | undefined,
    stoppedRef: { stopped: boolean },
  ) => CopilotSessionOptions;
  readonly handleEvent: (session: ActiveCopilotSession, event: SessionEvent) => Effect.Effect<void>;
  readonly requireSession: (
    threadId: ThreadId,
  ) => Effect.Effect<ActiveCopilotSession, ProviderAdapterSessionNotFoundError>;
}

export const makeStartSession =
  (deps: SessionOpsDeps): CopilotAdapterShape["startSession"] =>
  (input) =>
    Effect.gen(function* () {
      if (input.provider !== undefined && input.provider !== PROVIDER) {
        return yield* new ProviderAdapterValidationError({
          provider: PROVIDER,
          operation: "startSession",
          issue: `Expected provider '${PROVIDER}' but received '${input.provider}'.`,
        });
      }

      const existing = deps.sessions.get(input.threadId);
      if (existing) {
        return {
          provider: PROVIDER,
          status: existing.activeTurnId ? "running" : "ready",
          runtimeMode: existing.runtimeMode,
          threadId: input.threadId,
          sessionEpoch: existing.sessionEpoch,
          ...(existing.providerRuntimeExecutionTargetId
            ? { providerRuntimeExecutionTargetId: existing.providerRuntimeExecutionTargetId }
            : {}),
          ...(existing.workspaceExecutionTargetId
            ? { workspaceExecutionTargetId: existing.workspaceExecutionTargetId }
            : {}),
          ...(existing.cwd ? { cwd: existing.cwd } : {}),
          ...(existing.model ? { model: existing.model } : {}),
          resumeCursor: { sessionId: existing.session.sessionId },
          createdAt: existing.createdAt,
          updatedAt: existing.updatedAt,
          ...(existing.lastError ? { lastError: existing.lastError } : {}),
        } satisfies ProviderSession;
      }

      const copilotSettings = yield* deps.serverSettings.getSettings.pipe(
        Effect.map((settings) => settings.providers.copilot),
        Effect.orDie,
      );
      const executionContext = resolveProviderExecutionContext({
        providerRuntimeExecutionTargetId: input.providerRuntimeExecutionTargetId,
        workspaceExecutionTargetId: input.workspaceExecutionTargetId,
        executionTargetId: input.executionTargetId,
        cwd: input.cwd,
        defaultProviderRuntimeExecutionTargetId: getProviderCapabilities(PROVIDER)
          .supportsLocalRuntimeRemoteWorkspace
          ? LOCAL_EXECUTION_TARGET_ID
          : undefined,
        useLegacyExecutionTargetForProviderRuntime: false,
      });
      if (
        copilotSettings.binaryPath === "copilot" &&
        isLocalProviderRuntimeTarget(executionContext.providerRuntimeTarget) &&
        !deps.options?.clientFactory
      ) {
        yield* Effect.tryPromise({
          try: () => migrateBundledCopilotConfig(),
          catch: (cause) =>
            new ProviderAdapterProcessError({
              provider: PROVIDER,
              threadId: input.threadId,
              detail: toMessage(cause, "Failed to migrate bundled Copilot configuration."),
              cause,
            }),
        });
      }
      const remoteWorkspaceBridge =
        isLocalProviderRuntimeTarget(executionContext.providerRuntimeTarget) &&
        isRemoteWorkspaceTarget(executionContext.workspaceTarget)
          ? yield* Effect.tryPromise({
              try: () =>
                createCopilotRemoteWorkspaceBridge(
                  executionContext.workspaceTarget,
                  deps.options?.remoteWorkspaceReadinessProbe,
                  deps.options?.sessionFsOwner,
                ),
              catch: (cause) =>
                new ProviderAdapterProcessError({
                  provider: PROVIDER,
                  threadId: input.threadId,
                  detail: toMessage(
                    cause,
                    "Failed to prepare GitHub Copilot remote workspace bridge.",
                  ),
                  cause,
                }),
            })
          : undefined;
      const runtimeCwd = remoteWorkspaceBridge?.runtimeCwd ?? input.cwd;
      const sessionWorkingDirectory = runtimeCwd;
      const client = yield* Effect.tryPromise({
        try: () =>
          createLeasedCopilotClient(
            {
              binaryPath: copilotSettings.binaryPath,
              ...(runtimeCwd ? { workingDirectory: runtimeCwd } : {}),
              ...(remoteWorkspaceBridge?.clientSessionFsConfig
                ? { sessionFs: remoteWorkspaceBridge.clientSessionFsConfig }
                : {}),
            },
            deps.options?.clientFactory,
          ),
        catch: (cause) =>
          new ProviderAdapterProcessError({
            provider: PROVIDER,
            threadId: input.threadId,
            detail: toMessage(cause, "Failed to resolve GitHub Copilot runtime."),
            cause,
          }),
      }).pipe(
        Effect.tapError(() =>
          Effect.promise(async () => {
            await remoteWorkspaceBridge?.cleanup().catch(() => undefined);
          }),
        ),
      );
      const pendingApprovals = new Map<string, PendingApprovalRequest>();
      const pendingUserInputs = new Map<string, PendingUserInputRequest>();
      let activeTurn: TurnId | undefined;
      const stoppedRef = { stopped: false };
      const dispatcher = getThreadOrchestrationToolDispatcher();
      if (!dispatcher) {
        yield* Effect.promise(async () => {
          await client.stop().catch(() => []);
          await remoteWorkspaceBridge?.cleanup().catch(() => undefined);
        });
        return yield* new ProviderAdapterProcessError({
          provider: PROVIDER,
          threadId: input.threadId,
          detail: "Thread orchestration tools are not ready.",
        });
      }
      const orchestrationTools = createCopilotOrchestrationToolSurface({
        dispatcher,
        threadId: input.threadId,
      });
      const remoteSessionConfig = remoteWorkspaceBridge?.sessionConfig;
      const sessionConfig = deps.buildSessionConfig(
        {
          threadId: input.threadId,
          runtimeMode: input.runtimeMode,
          ...(sessionWorkingDirectory ? { cwd: sessionWorkingDirectory } : {}),
          ...(input.modelSelection ? { modelSelection: input.modelSelection } : {}),
          sessionConfigOverrides: {
            ...remoteSessionConfig,
            tools: {
              ...remoteSessionConfig?.tools,
              definitions: [
                ...(remoteSessionConfig?.tools?.definitions ?? []),
                ...orchestrationTools,
              ],
            },
          },
        },
        pendingApprovals,
        pendingUserInputs,
        () => activeTurn,
        stoppedRef,
      );

      const session = yield* Effect.tryPromise({
        try: () => {
          const sessionId =
            typeof input.resumeCursor === "object" &&
            input.resumeCursor !== null &&
            "sessionId" in input.resumeCursor &&
            typeof input.resumeCursor.sessionId === "string"
              ? input.resumeCursor.sessionId
              : undefined;
          // SDK v2 resume builds a new handle without the old callbacks, so it gets the full
          // options again. A session the runtime no longer knows (also one an older runtime
          // created, if it cannot be resumed) renews, as send and setModel already do.
          return sessionId
            ? client.resumeSession(sessionId, sessionConfig).catch((cause: unknown) => {
                if (!isSessionNotFoundError(cause)) throw cause;
                return client.createSession(sessionConfig);
              })
            : client.createSession(sessionConfig);
        },
        catch: (cause) =>
          new ProviderAdapterProcessError({
            provider: PROVIDER,
            threadId: input.threadId,
            detail: toMessage(cause, "Failed to start GitHub Copilot session."),
            cause,
          }),
      }).pipe(
        Effect.tapError(() =>
          Effect.promise(async () => {
            await client.stop().catch(() => []);
            await remoteWorkspaceBridge?.cleanup().catch(() => undefined);
          }),
        ),
      );

      const createdAt = new Date().toISOString();
      const sessionEpoch = input.sessionEpoch ?? 0;
      const record: ActiveCopilotSession = {
        client,
        session,
        threadId: input.threadId,
        sessionEpoch,
        createdAt,
        runtimeMode: input.runtimeMode,
        providerRuntimeExecutionTargetId:
          executionContext.executionTargets.providerRuntimeExecutionTargetId,
        workspaceExecutionTargetId: executionContext.executionTargets.workspaceExecutionTargetId,
        pendingApprovals,
        pendingUserInputs,
        turns: [],
        renewSession: () => client.createSession(sessionConfig),
        ...(remoteWorkspaceBridge?.cleanup
          ? { cleanupRemoteWorkspaceBridge: remoteWorkspaceBridge.cleanup }
          : {}),
        unsubscribe: () => {},
        cwd: input.cwd,
        model:
          input.modelSelection?.provider === "copilot" ? input.modelSelection.model : undefined,
        updatedAt: createdAt,
        lastError: undefined,
        activeTurnId: undefined,
        activeMessageId: undefined,
        lastUsage: undefined,
        planTrackingToolCallIds: new Set(),
        lastPlanFingerprint: undefined,
        get stopped() {
          return stoppedRef.stopped;
        },
        set stopped(value: boolean) {
          stoppedRef.stopped = value;
        },
      };

      record.unsubscribe = session.on((event) => {
        activeTurn =
          event.type === "assistant.turn_start" && !event.agentId
            ? TurnId.make(event.data.turnId)
            : activeTurn;
        void deps
          .handleEvent(record, event)
          .pipe(Effect.runPromise)
          .catch(() => undefined);
        activeTurn = record.activeTurnId;
      });

      deps.sessions.set(input.threadId, record);

      yield* deps.emit([
        yield* deps.makeSyntheticEvent(
          input.threadId,
          "session.started",
          input.resumeCursor !== undefined ? { resume: input.resumeCursor } : {},
        ),
        yield* deps.makeSyntheticEvent(input.threadId, "thread.started", {
          providerThreadId: session.sessionId,
        }),
        yield* deps.makeSyntheticEvent(input.threadId, "session.state.changed", {
          state: "ready",
          reason: "session.started",
        }),
      ]);

      return {
        provider: PROVIDER,
        status: "ready",
        runtimeMode: input.runtimeMode,
        threadId: input.threadId,
        sessionEpoch: record.sessionEpoch,
        ...(input.cwd ? { cwd: input.cwd } : {}),
        ...(executionContext.executionTargets.providerRuntimeExecutionTargetId
          ? {
              providerRuntimeExecutionTargetId:
                executionContext.executionTargets.providerRuntimeExecutionTargetId,
            }
          : {}),
        ...(executionContext.executionTargets.workspaceExecutionTargetId
          ? {
              workspaceExecutionTargetId:
                executionContext.executionTargets.workspaceExecutionTargetId,
            }
          : {}),
        ...(record.model ? { model: record.model } : {}),
        resumeCursor: { sessionId: session.sessionId },
        createdAt,
        updatedAt: createdAt,
      } satisfies ProviderSession;
    });
