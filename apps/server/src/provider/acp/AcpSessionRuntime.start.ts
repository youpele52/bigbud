import { Deferred, Duration, Effect, Ref } from "effect";
import * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/schema";

import {
  extractModelConfigId,
  parseSessionModeState,
  type AcpSessionModeState,
} from "./AcpRuntimeModel.ts";

import type {
  AcpSessionRequestLogEvent,
  AcpSessionRuntimeStartResult,
} from "./AcpSessionRuntime.methods.ts";
import {
  loadOrCreateSession,
  type AcpRunLoggedRequest,
  type AcpSessionSetupAgent,
  type AcpSessionSetupOptions,
} from "./AcpSessionRuntime.sessionSetup.ts";

/** `detail` of the `AcpTransportError` raised when `authenticate` outlives `authenticateTimeout`. */
export const ACP_AUTHENTICATE_TIMEOUT_DETAIL = "ACP authenticate timed out";

export function isAcpAuthenticateTimeoutError(error: EffectAcpErrors.AcpError): boolean {
  return error._tag === "AcpTransportError" && error.detail === ACP_AUTHENTICATE_TIMEOUT_DETAIL;
}

export type AcpStartState =
  | { readonly _tag: "NotStarted" }
  | {
      readonly _tag: "Starting";
      readonly deferred: Deferred.Deferred<AcpSessionRuntimeStartResult, EffectAcpErrors.AcpError>;
    }
  | { readonly _tag: "Started"; readonly result: AcpSessionRuntimeStartResult };

export interface AcpSessionStartOptions extends AcpSessionSetupOptions {
  readonly clientCapabilities?: EffectAcpSchema.InitializeRequest["clientCapabilities"];
  readonly clientInfo: {
    readonly name: string;
    readonly version: string;
  };
  readonly authMethodId?: string;
  readonly requestLogger?: (event: AcpSessionRequestLogEvent) => Effect.Effect<void, never>;
  /** Unset means no bound (today's behaviour). On expiry the process is stopped. */
  readonly authenticateTimeout?: Duration.Input;
}

interface AcpSessionRuntimeStartDeps {
  readonly options: AcpSessionStartOptions;
  readonly acp: {
    readonly agent: AcpSessionSetupAgent & {
      readonly initialize: (
        payload: EffectAcpSchema.InitializeRequest,
      ) => Effect.Effect<EffectAcpSchema.InitializeResponse, EffectAcpErrors.AcpError>;
      readonly authenticate: (
        payload: EffectAcpSchema.AuthenticateRequest,
      ) => Effect.Effect<unknown, EffectAcpErrors.AcpError>;
    };
  };
  readonly modeStateRef: Ref.Ref<AcpSessionModeState | undefined>;
  readonly configOptionsRef: Ref.Ref<ReadonlyArray<EffectAcpSchema.SessionConfigOption>>;
  readonly startStateRef: Ref.Ref<AcpStartState>;
  /** Stops the agent process; used when `authenticate` times out. */
  readonly stopProcess: Effect.Effect<void>;
}

export function makeStartMethods(
  deps: AcpSessionRuntimeStartDeps,
  runLoggedRequest: AcpRunLoggedRequest,
) {
  const initializeClientCapabilities = {
    fs: {
      readTextFile: false,
      writeTextFile: false,
      ...deps.options.clientCapabilities?.fs,
    },
    terminal: deps.options.clientCapabilities?.terminal ?? false,
    ...(deps.options.clientCapabilities?.auth
      ? { auth: deps.options.clientCapabilities.auth }
      : {}),
    ...(deps.options.clientCapabilities?.elicitation
      ? { elicitation: deps.options.clientCapabilities.elicitation }
      : {}),
    ...(deps.options.clientCapabilities?._meta
      ? { _meta: deps.options.clientCapabilities._meta }
      : {}),
  } satisfies NonNullable<EffectAcpSchema.InitializeRequest["clientCapabilities"]>;

  const startOnce = Effect.gen(function* () {
    const initializePayload = {
      protocolVersion: 1,
      clientCapabilities: initializeClientCapabilities,
      clientInfo: deps.options.clientInfo,
    } satisfies EffectAcpSchema.InitializeRequest;

    const initializeResult = yield* runLoggedRequest(
      "initialize",
      initializePayload,
      deps.acp.agent.initialize(initializePayload),
    );

    const authMethodId = resolveAuthMethodId(initializeResult, deps.options.authMethodId);
    if (authMethodId) {
      const authenticatePayload = {
        methodId: authMethodId,
      } satisfies EffectAcpSchema.AuthenticateRequest;

      yield* runLoggedRequest(
        "authenticate",
        authenticatePayload,
        boundAuthenticate(deps, deps.acp.agent.authenticate(authenticatePayload)),
      );
    }

    const { sessionId, sessionSetupResult } = yield* loadOrCreateSession(
      deps.options,
      deps.acp.agent,
      initializeResult,
      runLoggedRequest,
    );
    yield* Ref.set(deps.modeStateRef, parseSessionModeState(sessionSetupResult));
    yield* Ref.set(deps.configOptionsRef, sessionConfigOptionsFromSetup(sessionSetupResult));

    return {
      sessionId,
      initializeResult,
      sessionSetupResult,
      modelConfigId: extractModelConfigId(sessionSetupResult),
    } satisfies AcpSessionRuntimeStartResult;
  });

  const start = Effect.gen(function* () {
    const deferred = yield* Deferred.make<AcpSessionRuntimeStartResult, EffectAcpErrors.AcpError>();
    const effect = yield* Ref.modify(deps.startStateRef, (state) => {
      switch (state._tag) {
        case "Started":
          return [Effect.succeed(state.result), state] as const;
        case "Starting":
          return [Deferred.await(state.deferred), state] as const;
        case "NotStarted":
          return [
            startOnce.pipe(
              Effect.tap((result) =>
                Ref.set(deps.startStateRef, { _tag: "Started", result }).pipe(
                  Effect.andThen(Deferred.succeed(deferred, result)),
                ),
              ),
              Effect.onError((cause) =>
                Deferred.failCause(deferred, cause).pipe(
                  Effect.andThen(Ref.set(deps.startStateRef, { _tag: "NotStarted" })),
                ),
              ),
            ),
            { _tag: "Starting", deferred } satisfies AcpStartState,
          ] as const;
      }
    });
    return yield* effect;
  });

  return { start };
}

function resolveAuthMethodId(
  initializeResult: EffectAcpSchema.InitializeResponse,
  preferredAuthMethodId: string | undefined,
): string | undefined {
  if (!preferredAuthMethodId) {
    return undefined;
  }
  const authMethods = initializeResult.authMethods ?? [];
  return (
    authMethods.find((method) => method.id === preferredAuthMethodId)?.id ?? authMethods[0]?.id
  );
}

function sessionConfigOptionsFromSetup(
  response:
    | {
        readonly configOptions?: ReadonlyArray<EffectAcpSchema.SessionConfigOption> | null;
      }
    | undefined,
): ReadonlyArray<EffectAcpSchema.SessionConfigOption> {
  return response?.configOptions ?? [];
}

function boundAuthenticate<A>(
  deps: Pick<AcpSessionRuntimeStartDeps, "options" | "stopProcess">,
  authenticate: Effect.Effect<A, EffectAcpErrors.AcpError>,
): Effect.Effect<A, EffectAcpErrors.AcpError> {
  const timeout = deps.options.authenticateTimeout;
  if (timeout === undefined) {
    return authenticate;
  }
  return authenticate.pipe(
    Effect.timeoutOrElse({
      duration: timeout,
      orElse: () =>
        deps.stopProcess.pipe(
          Effect.andThen(
            Effect.fail(
              new EffectAcpErrors.AcpTransportError({
                detail: ACP_AUTHENTICATE_TIMEOUT_DETAIL,
                cause: { timeout: Duration.format(Duration.fromInputUnsafe(timeout)) },
              }),
            ),
          ),
        ),
    }),
  );
}
