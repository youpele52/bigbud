import { Deferred, Effect, Layer, Option, Ref, Schema, Scope, Context, Stream } from "effect";
import { ChildProcessSpawner } from "effect/process";
import * as EffectAcpClient from "effect-acp/client";
import * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/schema";
import type * as EffectAcpProtocol from "effect-acp/protocol";

import {
  NOOP_PROCESS_LEDGER_TICKET,
  ProcessLedger,
} from "../../process-ledger/Services/ProcessLedger.ts";
import {
  ACP_CHILD_FORCE_KILL_AFTER,
  addBoundedChildRelease,
  releaseChildProcessWithin,
} from "./AcpChildProcessRelease.ts";
import {
  type AcpParsedSessionEvent,
  type AcpSessionModeState,
  type AcpToolCallState,
} from "./AcpRuntimeModel.ts";
import {
  makeAcpSessionRuntimeMethods,
  type AcpSessionRuntimeStartResult as AcpSessionRuntimeStartResultShape,
} from "./AcpSessionRuntime.methods.ts";
import {
  makeAcpRawPermissionRequestCapture,
  withRawPermissionCapture,
} from "./AcpSessionRuntime.rawRequests.ts";
import { type AcpSessionStartOptions } from "./AcpSessionRuntime.start.ts";
import { resolveAcpSpawnEnv, type AcpSpawnEnvMode } from "./AcpSessionRuntime.spawnEnv.ts";
import {
  handleSessionUpdate,
  type AcpAssistantSegmentState,
} from "./AcpSessionRuntime.sessionUpdate.ts";
import {
  makeAcpRuntimeSubagentRouting,
  type AcpRuntimeSubagents,
  type AcpVendorSubagentDialect,
} from "./AcpSessionRuntime.subagents.ts";
import {
  bindAcpRootWork,
  makeAcpRootWork,
  type AcpRootWork,
} from "./AcpSessionRuntime.rootWork.ts";
import { makeProviderAdapterEventQueue } from "../providerEventQueueBounds.ts";
import { makeShellSafeCommand } from "@bigbud/shared/windowsShellCommand";

export interface AcpSpawnInput {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  /** Default `"merge"` (over `process.env`); `"replace"` passes `env` as the whole environment. */
  readonly envMode?: AcpSpawnEnvMode;
}

/** Answers an agent-to-client request that effect-acp's generated schema does not route. */
export type AcpExtRequestHandler = (
  params: unknown,
) => Effect.Effect<unknown, EffectAcpErrors.AcpError>;

export interface AcpSessionRuntimeOptions extends AcpSessionStartOptions {
  readonly spawn: AcpSpawnInput;
  /**
   * Registered per method on the client before `start`, e.g. `"elicitation/create"`. Methods the
   * generated schema routes (such as `session/elicitation`) never reach these handlers.
   */
  readonly extRequestHandlers?: Readonly<Record<string, AcpExtRequestHandler>>;
  /** Keep raw `session/request_permission` params for `takeRawPermissionRequest`. Default off. */
  readonly captureRawPermissionRequests?: boolean;
  /** A vendor's own subagent protocol; used only with `clientCapabilities.subagents`. */
  readonly vendorSubagents?: AcpVendorSubagentDialect;
  readonly protocolLogging?: {
    readonly logIncoming?: boolean;
    readonly logOutgoing?: boolean;
    readonly logger?: (event: EffectAcpProtocol.AcpProtocolLogEvent) => Effect.Effect<void, never>;
  };
}

export interface AcpSessionRequestLogEvent {
  readonly method: string;
  readonly payload: unknown;
  readonly status: "started" | "succeeded" | "failed";
  readonly result?: unknown;
  readonly cause?: import("effect").Cause.Cause<EffectAcpErrors.AcpError>;
}

export interface AcpSessionRuntimeStartResult {
  readonly sessionId: string;
  readonly initializeResult: EffectAcpSchema.InitializeResponse;
  readonly sessionSetupResult:
    | EffectAcpSchema.LoadSessionResponse
    | EffectAcpSchema.NewSessionResponse
    | EffectAcpSchema.ResumeSessionResponse;
  readonly modelConfigId: string | undefined;
}

export interface AcpSessionRuntimeShape {
  readonly handleRequestPermission: EffectAcpClient.AcpClientShape["handleRequestPermission"];
  readonly handleElicitation: EffectAcpClient.AcpClientShape["handleElicitation"];
  readonly handleReadTextFile: EffectAcpClient.AcpClientShape["handleReadTextFile"];
  readonly handleWriteTextFile: EffectAcpClient.AcpClientShape["handleWriteTextFile"];
  readonly handleCreateTerminal: EffectAcpClient.AcpClientShape["handleCreateTerminal"];
  readonly handleTerminalOutput: EffectAcpClient.AcpClientShape["handleTerminalOutput"];
  readonly handleTerminalWaitForExit: EffectAcpClient.AcpClientShape["handleTerminalWaitForExit"];
  readonly handleTerminalKill: EffectAcpClient.AcpClientShape["handleTerminalKill"];
  readonly handleTerminalRelease: EffectAcpClient.AcpClientShape["handleTerminalRelease"];
  readonly handleSessionUpdate: EffectAcpClient.AcpClientShape["handleSessionUpdate"];
  readonly handleElicitationComplete: EffectAcpClient.AcpClientShape["handleElicitationComplete"];
  readonly handleUnknownExtRequest: EffectAcpClient.AcpClientShape["handleUnknownExtRequest"];
  readonly handleUnknownExtNotification: EffectAcpClient.AcpClientShape["handleUnknownExtNotification"];
  readonly handleExtRequest: EffectAcpClient.AcpClientShape["handleExtRequest"];
  readonly handleExtNotification: EffectAcpClient.AcpClientShape["handleExtNotification"];
  /** False only once the agent process exit is already observed (the next prompt cannot start). */
  readonly isAlive: Effect.Effect<boolean>;
  /**
   * Raw params of the latest permission request for `toolCallId` (fields the generated schema
   * drops, such as `subject`, included), removed once taken. Always `undefined` unless
   * `captureRawPermissionRequests` is set.
   */
  readonly takeRawPermissionRequest: (
    toolCallId: string,
  ) => Effect.Effect<Record<string, unknown> | undefined>;
  readonly start: () => Effect.Effect<AcpSessionRuntimeStartResult, EffectAcpErrors.AcpError>;
  readonly getEvents: () => Stream.Stream<AcpParsedSessionEvent, never>;
  readonly getModeState: Effect.Effect<AcpSessionModeState | undefined>;
  readonly getConfigOptions: Effect.Effect<ReadonlyArray<EffectAcpSchema.SessionConfigOption>>;
  readonly prompt: (
    payload: Omit<EffectAcpSchema.PromptRequest, "sessionId">,
  ) => Effect.Effect<EffectAcpSchema.PromptResponse, EffectAcpErrors.AcpError>;
  readonly cancel: Effect.Effect<void, EffectAcpErrors.AcpError>;
  /** `session/cancel` for a child session, or the root when omitted. */
  readonly cancelSession?: (sessionId?: string) => Effect.Effect<void, EffectAcpErrors.AcpError>;
  /** ACP v1 subagents (child sessions); `enabled` only when the client opted in. */
  readonly subagents?: AcpRuntimeSubagents;
  /** Root tool calls and reply segment; absent on test fakes. */
  readonly rootWork?: AcpRootWork;
  readonly setMode: (
    modeId: string,
  ) => Effect.Effect<EffectAcpSchema.SetSessionModeResponse, EffectAcpErrors.AcpError>;
  readonly setConfigOption: (
    configId: string,
    value: string | boolean,
  ) => Effect.Effect<EffectAcpSchema.SetSessionConfigOptionResponse, EffectAcpErrors.AcpError>;
  readonly setModel: (model: string) => Effect.Effect<void, EffectAcpErrors.AcpError>;
  readonly request: (
    method: string,
    payload: unknown,
  ) => Effect.Effect<unknown, EffectAcpErrors.AcpError>;
  readonly notify: (
    method: string,
    payload: unknown,
  ) => Effect.Effect<void, EffectAcpErrors.AcpError>;
}

export class AcpSessionRuntime extends Context.Service<AcpSessionRuntime, AcpSessionRuntimeShape>()(
  "bigcode/provider/acp/AcpSessionRuntime",
) {
  static layer(
    options: AcpSessionRuntimeOptions,
  ): Layer.Layer<
    AcpSessionRuntime,
    EffectAcpErrors.AcpError,
    ChildProcessSpawner.ChildProcessSpawner
  > {
    return Layer.effect(AcpSessionRuntime, makeAcpSessionRuntime(options));
  }
}

const makeAcpSessionRuntime = (
  options: AcpSessionRuntimeOptions,
): Effect.Effect<
  AcpSessionRuntimeShape,
  EffectAcpErrors.AcpError,
  ChildProcessSpawner.ChildProcessSpawner | Scope.Scope
> =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const runtimeScope = yield* Scope.Scope;
    const eventQueue = yield* makeProviderAdapterEventQueue<AcpParsedSessionEvent>();
    const modeStateRef = yield* Ref.make<AcpSessionModeState | undefined>(undefined);
    const toolCallsRef = yield* Ref.make(new Map<string, AcpToolCallState>());
    const assistantSegmentRef = yield* Ref.make<AcpAssistantSegmentState>({ nextSegmentIndex: 0 });
    const configOptionsRef = yield* Ref.make<ReadonlyArray<EffectAcpSchema.SessionConfigOption>>(
      [],
    );
    const startStateRef = yield* Ref.make<
      | { readonly _tag: "NotStarted" }
      | {
          readonly _tag: "Starting";
          readonly deferred: Deferred.Deferred<
            AcpSessionRuntimeStartResultShape,
            EffectAcpErrors.AcpError
          >;
        }
      | { readonly _tag: "Started"; readonly result: AcpSessionRuntimeStartResultShape }
    >({ _tag: "NotStarted" });

    const spawnEnv = resolveAcpSpawnEnv(options.spawn.env, options.spawn.envMode);
    const rawPermissionCapture = options.captureRawPermissionRequests
      ? makeAcpRawPermissionRequestCapture()
      : undefined;
    const protocolLogging = withRawPermissionCapture(options.protocolLogging, rawPermissionCapture);
    const child = yield* spawner
      .spawn(
        makeShellSafeCommand(options.spawn.command, [...options.spawn.args], {
          ...(options.spawn.cwd ? { cwd: options.spawn.cwd } : {}),
          ...(spawnEnv ? { env: spawnEnv } : {}),
          // Keep the spawner's default `detached: true` so group kill reaches Cursor's worker.
          forceKillAfter: ACP_CHILD_FORCE_KILL_AFTER,
        }),
      )
      .pipe(
        Effect.provideService(Scope.Scope, runtimeScope),
        Effect.mapError(
          (cause) =>
            new EffectAcpErrors.AcpSpawnError({
              command: options.spawn.command,
              cause,
            }),
        ),
      );
    // Recorded so a backend that dies without running finalizers cannot orphan the agent: the
    // next backend reaps it. Optional like other server-wide services, so tests and probes need
    // no ledger; the server provides one. The release is registered before the (async) record
    // write so an interruption in between still gets the bounded kill, and the record is dropped
    // only after that kill.
    const ledger = Option.getOrUndefined(yield* Effect.serviceOption(ProcessLedger));
    const ledgerTicket = yield* Ref.make(NOOP_PROCESS_LEDGER_TICKET);
    // `forceKillAfter` alone does not bound the exit wait in this Effect version.
    yield* addBoundedChildRelease(
      runtimeScope,
      child,
      ACP_CHILD_FORCE_KILL_AFTER,
      Effect.flatMap(Ref.get(ledgerTicket), (ticket) => ticket.release),
    );
    if (ledger) {
      yield* ledger
        .track({
          pid: Number(child.pid),
          command: options.spawn.command,
          args: options.spawn.args,
          // Detached on POSIX (the spawner default), so the agent leads its own process group.
          kill: "group",
          label: "acp-agent",
        })
        .pipe(
          Effect.flatMap((ticket) => Ref.set(ledgerTicket, ticket)),
          // Bounded (the identity probe has a timeout); never leaves a record nothing releases.
          Effect.uninterruptible,
        );
    }

    const acpContext = yield* Layer.build(
      EffectAcpClient.layerChildProcess(child, {
        ...(protocolLogging?.logIncoming !== undefined
          ? { logIncoming: protocolLogging.logIncoming }
          : {}),
        ...(protocolLogging?.logOutgoing !== undefined
          ? { logOutgoing: protocolLogging.logOutgoing }
          : {}),
        ...(protocolLogging?.logger ? { logger: protocolLogging.logger } : {}),
      }),
    ).pipe(Effect.provideService(Scope.Scope, runtimeScope));

    const acp = yield* Effect.service(EffectAcpClient.AcpClient).pipe(Effect.provide(acpContext));

    const rootSessionId = Ref.get(startStateRef).pipe(
      Effect.map((state) => (state._tag === "Started" ? state.result.sessionId : undefined)),
    );
    const vendor = options.vendorSubagents;
    const subagentRouting = makeAcpRuntimeSubagentRouting({
      enabled: options.clientCapabilities?.subagents != null,
      queue: eventQueue,
      rootSessionId,
      ...(vendor
        ? {
            readRootUpdate: vendor.readRootUpdate,
            cancelChild: (childSessionId: string) =>
              rootSessionId.pipe(
                Effect.flatMap((root) =>
                  vendor.cancel({
                    request: acp.raw.request,
                    rootSessionId: root ?? "",
                    childSessionId,
                  }),
                ),
              ),
          }
        : {}),
      handleRoot: (notification) =>
        handleSessionUpdate({
          queue: eventQueue,
          modeStateRef,
          toolCallsRef,
          assistantSegmentRef,
          params: notification,
        }),
      cancelSession: (sessionId) => acp.agent.cancel({ sessionId }),
    });
    yield* acp.handleSessionUpdate(subagentRouting.handleSessionUpdate);
    yield* acp.handleSubagentUpdate(subagentRouting.handleSubagentUpdate);

    for (const [method, handler] of Object.entries(options.extRequestHandlers ?? {})) {
      yield* acp.handleExtRequest(method, Schema.Unknown, handler);
    }

    const methods = makeAcpSessionRuntimeMethods({
      options,
      acp,
      eventQueue,
      modeStateRef,
      assistantSegmentRef,
      configOptionsRef,
      startStateRef,
      stopProcess: releaseChildProcessWithin(child, ACP_CHILD_FORCE_KILL_AFTER),
      promptPhase: {
        started: subagentRouting.notePromptStarted,
        returned: subagentRouting.notePromptReturned,
      },
    });

    const rootWork = makeAcpRootWork({
      queue: eventQueue,
      assistantSegmentRef,
      toolCallsRef,
    });

    return {
      handleRequestPermission: acp.handleRequestPermission,
      handleElicitation: acp.handleElicitation,
      handleReadTextFile: acp.handleReadTextFile,
      handleWriteTextFile: acp.handleWriteTextFile,
      handleCreateTerminal: acp.handleCreateTerminal,
      handleTerminalOutput: acp.handleTerminalOutput,
      handleTerminalWaitForExit: acp.handleTerminalWaitForExit,
      handleTerminalKill: acp.handleTerminalKill,
      handleTerminalRelease: acp.handleTerminalRelease,
      handleSessionUpdate: acp.handleSessionUpdate,
      handleElicitationComplete: acp.handleElicitationComplete,
      handleUnknownExtRequest: acp.handleUnknownExtRequest,
      handleUnknownExtNotification: acp.handleUnknownExtNotification,
      handleExtRequest: acp.handleExtRequest,
      handleExtNotification: acp.handleExtNotification,
      // An unknown status is treated as alive, so an uncertain exit is never called pre-dispatch.
      isAlive: child.isRunning.pipe(Effect.orElseSucceed(() => true)),
      takeRawPermissionRequest: (toolCallId) =>
        Effect.sync(() => rawPermissionCapture?.take(toolCallId)),
      subagents: subagentRouting.subagents,
      ...methods,
      rootWork,
      ...bindAcpRootWork(rootWork, methods),
    } satisfies AcpSessionRuntimeShape;
  });
