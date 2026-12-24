import {
  CodexDestinationRuntime,
  admitWorkspaceTurn,
  makeIsolatedStart,
} from "./Adapter.destination.ts";
import { ProviderSessionDirectory } from "../../Services/ProviderSessionDirectory.ts";
import { WorkspaceTurn } from "../../../workspace-access/WorkspaceTurn.ts";
import { LOCAL_EXECUTION_TARGET_ID } from "@bigbud/contracts";
import { Effect, Queue, Stream } from "effect";

import { ProviderAdapterProcessError, ProviderAdapterValidationError } from "../../Errors.ts";
import type { CodexAdapterShape } from "../../Services/Codex/Adapter.ts";
import { makeCodexInspectActiveTurn } from "./Adapter.inspection.ts";
import { CodexSessionUnavailableError } from "../../../codex/codexAppServerManager.errors.ts";
import type { CodexAppServerStartSessionInput } from "../../../codex/codexAppServerManager.ts";
import {
  buildCodexSessionOrchestrationConfig,
  composeBridgeCleanups,
  prepareThreadOrchestrationMcpBridge,
} from "../../../orchestration-tools/orchestrationMcpBridge.session.ts";
import { mergeCodexConfigArgs } from "../../../orchestration-tools/orchestrationMcpBridge.ts";
import {
  createCodexThreadOrchestrationDynamicToolHandler,
  createCodexThreadOrchestrationDynamicTools,
} from "../../../orchestration-tools/codexThreadDynamicTools.ts";
import {
  canReadManagedProviderPaths,
  prepareManagedAttachmentContext,
} from "../../../attachments/providerAttachments.managed.ts";
import { ServerConfig } from "../../../startup/config.ts";
import { ServerSettingsService } from "../../../ws/serverSettings.ts";
import { isLocalProviderRuntimeTarget } from "../../../provider-runtime/providerRuntimeTarget.ts";
import { isRemoteWorkspaceTarget } from "../../../workspace-target/workspaceTarget.ts";
import { getProviderCapabilities } from "../../providerCapabilities.ts";
import { resolveProviderExecutionContext } from "../../providerExecutionContext.ts";
import { registerCodexEventDelivery } from "./Adapter.stream.delivery.ts";
import { toCodexManagerModelSelection } from "./Adapter.session.modelSelection.ts";
import { toRequestError, toStartSessionError } from "./Adapter.session.shared.ts";
import { PROVIDER, toMessage, type CodexAdapterLiveOptions } from "./Adapter.types.ts";
import { acquireCodexManager, resolveCodexNativeEventLogger } from "./Adapter.session.bootstrap.ts";
import { prepareCodexRemoteWorkspaceBridge } from "./Adapter.session.remoteWorkspace.ts";
import { REMOTE_WORKSPACE_MCP_SERVER_NAME } from "../../../remote-workspace-bridge/remoteWorkspaceTools.ts";
import { makeCodexTurnControl } from "./Adapter.session.turnControl.ts";
import { makeCodexControls } from "./Adapter.controls.ts";
import { peerToolsOfferedTo } from "../../../orchestration-tools/peerTools.shared.ts";

import { PROVIDER_SUBAGENT_CAPABILITIES } from "../../providerSubagents.capabilities.ts";
import { selectedNativeOption } from "../../providerModeGroups.native.ts";
import { codexInteractionModeForTurn } from "./Provider.modes.ts";
/** Builds the full Codex adapter shape given a manager and supporting services. */
export const makeCodexAdapter = Effect.fn("makeCodexAdapter")(function* (
  options?: CodexAdapterLiveOptions,
) {
  const serverConfig = yield* Effect.service(ServerConfig);
  const nativeEventLogger = yield* resolveCodexNativeEventLogger(options);
  const manager = yield* Effect.acquireRelease(acquireCodexManager(options), (m) =>
    Effect.sync(() => {
      try {
        m.stopAll();
      } catch {
        // Finalizers should never fail and block shutdown.
      }
    }),
  );
  const serverSettingsService = yield* ServerSettingsService;
  const isolatedStart = makeIsolatedStart(manager, yield* ProviderSessionDirectory);
  let eventDeliveryFailure: unknown;

  const startSession: CodexAdapterShape["startSession"] = Effect.fn("startSession")(
    function* (input) {
      if (eventDeliveryFailure)
        return yield* toStartSessionError(input.threadId, eventDeliveryFailure);
      if (input.provider !== undefined && input.provider !== PROVIDER) {
        return yield* new ProviderAdapterValidationError({
          provider: PROVIDER,
          operation: "startSession",
          issue: `Expected provider '${PROVIDER}' but received '${input.provider}'.`,
        });
      }

      const codexSettings = yield* serverSettingsService.getSettings.pipe(
        Effect.map((settings) => settings.providers.codex),
        Effect.mapError(
          (error) =>
            new ProviderAdapterProcessError({
              provider: PROVIDER,
              threadId: input.threadId,
              detail: error.message,
              cause: error,
            }),
        ),
      );
      const binaryPath = codexSettings.binaryPath;
      const isolated = yield* isolatedStart(input, binaryPath);
      if (isolated) return isolated;
      const homePath = codexSettings.homePath;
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
      const orchestrationBridge = yield* Effect.tryPromise({
        try: () =>
          prepareThreadOrchestrationMcpBridge({
            stateDir: serverConfig.stateDir,
            threadId: input.threadId,
            host: serverConfig.host,
            port: serverConfig.port,
            providerSessionId: `codex:${input.threadId}:${input.sessionEpoch ?? 0}`,
          }),
        catch: (cause) =>
          new ProviderAdapterProcessError({
            provider: PROVIDER,
            threadId: input.threadId,
            detail: toMessage(cause, "Failed to prepare Codex thread orchestration bridge."),
            cause,
          }),
      });
      const remoteWorkspaceBridge =
        isLocalProviderRuntimeTarget(executionContext.providerRuntimeTarget) &&
        isRemoteWorkspaceTarget(executionContext.workspaceTarget)
          ? yield* prepareCodexRemoteWorkspaceBridge({
              workspaceTarget: executionContext.workspaceTarget,
              orchestrationBridge,
              threadId: input.threadId,
              readinessProbe: options?.remoteWorkspaceReadinessProbe,
            })
          : undefined;
      const orchestrationConfig = buildCodexSessionOrchestrationConfig(orchestrationBridge);
      const orchestrationDynamicTools = createCodexThreadOrchestrationDynamicTools({
        delegatedModelChoice: true,
        peerTools: peerToolsOfferedTo(input.threadId),
      });
      // The orchestration MCP config names local paths (node, bridge script) that an
      // owner-run remote app-server cannot start, and the owner refuses free-form `-c`
      // overrides; such a session keeps the dynamic orchestration tools only.
      const ownerRemote = !isLocalProviderRuntimeTarget(executionContext.providerRuntimeTarget);
      const mergedConfigArgs = ownerRemote
        ? (remoteWorkspaceBridge?.configArgs ?? [])
        : mergeCodexConfigArgs(remoteWorkspaceBridge?.configArgs, orchestrationConfig);
      const cleanupBridge = composeBridgeCleanups(
        remoteWorkspaceBridge?.cleanup,
        orchestrationBridge.cleanup,
      );
      const managerModelSelection = toCodexManagerModelSelection(input.modelSelection);
      const managerInput: CodexAppServerStartSessionInput = {
        threadId: input.threadId,
        provider: "codex",
        providerRuntimeExecutionTargetId:
          executionContext.executionTargets.providerRuntimeExecutionTargetId,
        workspaceExecutionTargetId: executionContext.executionTargets.workspaceExecutionTargetId,
        executionTargetId: executionContext.executionTargets.executionTargetId,
        ...(remoteWorkspaceBridge?.cwd
          ? { cwd: remoteWorkspaceBridge.cwd }
          : input.cwd !== undefined
            ? { cwd: input.cwd }
            : {}),
        ...(input.resumeCursor !== undefined ? { resumeCursor: input.resumeCursor } : {}),
        runtimeMode: input.runtimeMode,
        ...(input.sessionEpoch !== undefined ? { sessionEpoch: input.sessionEpoch } : {}),
        binaryPath,
        customModels: codexSettings.customModels,
        ...(homePath ? { homePath } : {}),
        ...(mergedConfigArgs.length > 0 ? { configArgs: mergedConfigArgs } : {}),
        expectedMcpServerNames: ownerRemote ? [] : [orchestrationConfig.serverName],
        ...(remoteWorkspaceBridge
          ? { requiredMcpServerNames: [REMOTE_WORKSPACE_MCP_SERVER_NAME] }
          : {}),
        dynamicTools: orchestrationDynamicTools,
        dynamicToolCallHandler: createCodexThreadOrchestrationDynamicToolHandler(input.threadId),
        ...(cleanupBridge ? { cleanupRemoteWorkspaceBridge: cleanupBridge } : {}),
        ...(remoteWorkspaceBridge?.promptPrefix
          ? { developerInstructions: remoteWorkspaceBridge.promptPrefix }
          : {}),
        ...managerModelSelection,
      };

      return yield* Effect.tryPromise({
        try: () => {
          if (eventDeliveryFailure) throw eventDeliveryFailure;
          return manager.startSession(managerInput);
        },
        catch: (cause) => toStartSessionError(input.threadId, cause),
      }).pipe(
        Effect.tapError(() =>
          Effect.sync(() => {
            void cleanupBridge().catch(() => undefined);
          }),
        ),
      );
    },
  );

  const sendTurn: CodexAdapterShape["sendTurn"] = Effect.fn("sendTurn")(function* (input) {
    if (eventDeliveryFailure)
      return yield* toRequestError(input.threadId, "turn/start", eventDeliveryFailure);
    const workspace = yield* WorkspaceTurn;
    const isolated = yield* CodexDestinationRuntime;
    const session = manager.listSessions().find((session) => session.threadId === input.threadId);
    const prepared = yield* Effect.tryPromise({
      try: () =>
        prepareManagedAttachmentContext(
          input.input ?? "",
          input.attachments ?? [],
          serverConfig.attachmentsDir,
          canReadManagedProviderPaths(session),
        ),
      catch: (cause) => toRequestError(input.threadId, "turn/start", cause),
    });
    const codexAttachments = prepared.attachments
      .filter(({ attachment }) => attachment.type === "image")
      .map(({ attachment, bytes }) => ({
        type: "image" as const,
        url: `data:${attachment.mimeType};base64,${bytes.toString("base64")}`,
      }));
    const unsupported = prepared.attachments.find(
      ({ attachment, path }) =>
        attachment.type !== "image" && !path && prepared.unextractableIds.includes(attachment.id),
    );
    if (unsupported) {
      return yield* toRequestError(
        input.threadId,
        "turn/start",
        new Error(
          `Codex cannot read attachment '${unsupported.attachment.name}' on this execution target and no usable text was extracted. Reattach a text-readable version.`,
        ),
      );
    }

    return yield* Effect.tryPromise({
      try: () => {
        if (eventDeliveryFailure) throw eventDeliveryFailure;
        if ((workspace || isolated) && !manager.hasSession(input.threadId))
          throw new CodexSessionUnavailableError("missing", input.sessionEpoch);
        const managerModelSelection = toCodexManagerModelSelection(input.modelSelection);
        const interactionMode = codexInteractionModeForTurn({
          selectedOption: selectedNativeOption(input.providerModeSelection),
          interactionMode: input.interactionMode,
        });
        const managerInput = {
          threadId: input.threadId,
          input: prepared.text,
          ...admitWorkspaceTurn(input, workspace, isolated, session),
          ...managerModelSelection,
          ...(interactionMode !== undefined ? { interactionMode } : {}),
          ...(codexAttachments.length > 0 ? { attachments: codexAttachments } : {}),
        };
        return manager.sendTurn(managerInput);
      },
      catch: (cause) => toRequestError(input.threadId, "turn/start", cause),
    }).pipe(
      Effect.map((result) => ({
        ...result,
        threadId: input.threadId,
      })),
    );
  });

  const { interruptTurn, steerTurn, stopThreadSubagents } = makeCodexTurnControl(manager);

  const readThread: CodexAdapterShape["readThread"] = (threadId) =>
    Effect.tryPromise({
      try: () => manager.readThread(threadId),
      catch: (cause) => toRequestError(threadId, "thread/read", cause),
    }).pipe(
      Effect.map((snapshot) => ({
        threadId,
        turns: snapshot.turns,
      })),
    );

  const rollbackThread: CodexAdapterShape["rollbackThread"] = (threadId, numTurns) => {
    if (!Number.isInteger(numTurns) || numTurns < 1) {
      return Effect.fail(
        new ProviderAdapterValidationError({
          provider: PROVIDER,
          operation: "rollbackThread",
          issue: "numTurns must be an integer >= 1.",
        }),
      );
    }

    return Effect.tryPromise({
      try: () => manager.rollbackThread(threadId, numTurns),
      catch: (cause) => toRequestError(threadId, "thread/rollback", cause),
    }).pipe(
      Effect.map((snapshot) => ({
        threadId,
        turns: snapshot.turns,
      })),
    );
  };

  const respondToRequest: CodexAdapterShape["respondToRequest"] = (threadId, requestId, decision) =>
    Effect.tryPromise({
      try: () => manager.respondToRequest(threadId, requestId, decision),
      catch: (cause) => toRequestError(threadId, "item/requestApproval/decision", cause),
    });

  const respondToUserInput: CodexAdapterShape["respondToUserInput"] = (
    threadId,
    requestId,
    answers,
  ) =>
    Effect.tryPromise({
      try: () => manager.respondToUserInput(threadId, requestId, answers),
      catch: (cause) => toRequestError(threadId, "item/tool/requestUserInput", cause),
    });

  const stopSession: CodexAdapterShape["stopSession"] = (threadId) =>
    Effect.sync(() => {
      manager.stopSession(threadId);
    });

  const listSessions: CodexAdapterShape["listSessions"] = () =>
    Effect.sync(() => manager.listSessions());

  const hasSession: CodexAdapterShape["hasSession"] = (threadId) =>
    Effect.sync(() => manager.hasSession(threadId));

  const stopAll: CodexAdapterShape["stopAll"] = () =>
    Effect.sync(() => {
      manager.stopAll();
    });

  const runtimeEventQueue =
    yield* Queue.bounded<import("@bigbud/contracts").ProviderRuntimeEvent>(256);
  yield* Effect.acquireRelease(
    registerCodexEventDelivery(manager, runtimeEventQueue, nativeEventLogger, (cause) => {
      eventDeliveryFailure =
        cause instanceof Error ? cause : new Error("Codex event delivery stopped.");
    }),
    (unregister) => Effect.sync(unregister).pipe(Effect.andThen(Queue.shutdown(runtimeEventQueue))),
  );

  return {
    ...makeCodexControls(manager, () => eventDeliveryFailure),
    provider: PROVIDER,
    capabilities: {
      sessionModelSwitch: "in-session",
      conversationRewind: "transcript-and-files",
      subagents: PROVIDER_SUBAGENT_CAPABILITIES.codex,
      supportsSteer: true,
      turnControl: {
        nativeSteer: true,
        interruptTarget: "exact-turn",
        activeTurnInspection: "authoritative",
        continuation: true,
      },
    },
    startSession,
    sendTurn,
    interruptTurn,
    steerTurn,
    stopThreadSubagents,
    inspectActiveTurn: makeCodexInspectActiveTurn(manager),
    confirmInspectedTurn: (threadId, turnId, epoch, status, publication) =>
      Effect.sync(() => manager.confirmInspectedTurn(threadId, turnId, epoch, status, publication)),
    readThread,
    rollbackThread,
    prepareRewind: (input) =>
      Effect.tryPromise({
        try: () => manager.prepareRewind(input),
        catch: (cause) => toRequestError(input.threadId, "thread/revert.preflight", cause),
      }),
    revertThread: (input) =>
      Effect.tryPromise({
        try: () => manager.revertThread(input),
        catch: (cause) => toRequestError(input.threadId, "thread/revert", cause),
      }).pipe(Effect.asVoid),
    verifyRewind: (input) =>
      Effect.tryPromise({
        try: () => manager.verifyRewind(input),
        catch: (cause) => toRequestError(input.threadId, "thread/revert.verify", cause),
      }).pipe(Effect.asVoid),
    respondToRequest,
    respondToUserInput,
    stopSession,
    setProviderModes: (session, modes) =>
      Effect.sync(() => manager.setRuntimeMode(session, modes.runtimeMode)),
    listSessions,
    hasSession,
    stopAll,
    get streamEvents() {
      return Stream.fromQueue(runtimeEventQueue);
    },
  } satisfies CodexAdapterShape;
});
