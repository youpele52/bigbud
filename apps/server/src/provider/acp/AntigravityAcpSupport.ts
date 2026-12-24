/**
 * Builds the shared ACP runtime for `agy acp` and classifies its sign-in and resume errors.
 *
 * Adapted from upstream t3code `acp/AntigravityAcpSupport.ts` (`makeAntigravityAcpRuntime`) and
 * `antigravityAuthSupport.ts` (`isAntigravitySignInRequiredError`), rewritten on bigbud's
 * `AcpSessionRuntime` opt-in options (Phase 2b). Left behind: the profile MCP wait, stdout/stderr
 * auth transforms, client file reads and the system-prompt append.
 *
 * @module AntigravityAcpSupport
 */
import { Duration, Effect, Layer, Schema, Scope } from "effect";
import { ChildProcessSpawner } from "effect/process";
import * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/schema";

import { DEFAULT_ORCHESTRATION_MCP_SERVER_NAME } from "../../orchestration-tools/orchestrationMcpBridge.template.shared.ts";
import {
  AcpSessionRuntime,
  type AcpExtRequestHandler,
  type AcpSessionRuntimeOptions,
  type AcpSessionRuntimeShape,
} from "./AcpSessionRuntime.ts";
import { isAcpAuthenticateTimeoutError } from "./AcpSessionRuntime.start.ts";
import { buildAntigravityAcpSpawnInput } from "./AntigravityAcpSupport.env.ts";
import { antigravitySessionMeta } from "./AntigravityAcpSupport.version.ts";

export const ANTIGRAVITY_AUTH_METHOD_ID = "oauth-personal";
/** Signed in takes about 1 s and signed out (fake SSH_CONNECTION) about 80 ms (G3, G4). */
export const ANTIGRAVITY_AUTHENTICATE_TIMEOUT: Duration.Input = "20 seconds";
/** agy asks its own questions through MCP-style form elicitation (G6). */
export const ANTIGRAVITY_ELICITATION_METHOD = "elicitation/create";
export const ANTIGRAVITY_ORCHESTRATION_MCP_SERVER = DEFAULT_ORCHESTRATION_MCP_SERVER_NAME;
export const ANTIGRAVITY_SIGN_IN_INSTRUCTION =
  "Antigravity is signed out. Run `agy login` in a terminal on this machine, then refresh Antigravity in bigbud.";

export { isAcpAuthenticateTimeoutError as isAntigravityAuthenticateTimeoutError };

export interface AntigravityAcpRuntimeInput extends Omit<
  AcpSessionRuntimeOptions,
  | "spawn"
  | "clientInfo"
  | "clientCapabilities"
  | "authMethodId"
  | "authenticateTimeout"
  | "sessionMeta"
  | "resumeMethod"
  | "resumeFailurePolicy"
  | "extRequestHandlers"
> {
  readonly childProcessSpawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly binaryPath: string | null | undefined;
  readonly profileDirectory: string;
  /** Working directory of the agent process; defaults to `cwd`. */
  readonly spawnCwd?: string;
  /** Defaults to `[bigbud_orchestration]` when any MCP server is passed, else none. */
  readonly eagerMcpServers?: ReadonlyArray<string>;
  /** Answers agy's `elicitation/create` questions; absent means no form capability is advertised. */
  readonly onElicitation?: AcpExtRequestHandler;
  readonly authenticateTimeout?: Duration.Input;
  readonly clientVersion?: string;
  readonly baseEnv?: NodeJS.ProcessEnv;
}

/** The shared runtime options for agy (pure, so the wiring is testable without a process). */
export function buildAntigravityAcpRuntimeOptions(
  input: Omit<AntigravityAcpRuntimeInput, "childProcessSpawner">,
): AcpSessionRuntimeOptions {
  const {
    binaryPath,
    profileDirectory,
    spawnCwd,
    eagerMcpServers,
    onElicitation,
    authenticateTimeout,
    clientVersion,
    baseEnv,
    ...shared
  } = input;
  const eager =
    eagerMcpServers ??
    (shared.mcpServers && shared.mcpServers.length > 0
      ? [ANTIGRAVITY_ORCHESTRATION_MCP_SERVER]
      : []);
  return {
    ...shared,
    spawn: buildAntigravityAcpSpawnInput({
      binaryPath,
      profileDirectory,
      cwd: spawnCwd ?? shared.cwd,
      ...(baseEnv ? { baseEnv } : {}),
    }),
    clientInfo: { name: "bigbud", version: clientVersion ?? "0.0.0" },
    // Advertising writes would swap agy's diff edits for whole-file client edits. ACP v1
    // subagents are opted in (plan Phase 4 step 1); if agy only merges subagent activity into
    // the parent session, bigbud shows just what it reports and invents no subagent entries.
    clientCapabilities: {
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
      ...(onElicitation ? { elicitation: { form: {} } } : {}),
      subagents: {},
    },
    authMethodId: ANTIGRAVITY_AUTH_METHOD_ID,
    authenticateTimeout: authenticateTimeout ?? ANTIGRAVITY_AUTHENTICATE_TIMEOUT,
    sessionMeta: (initializeResult: EffectAcpSchema.InitializeResponse) =>
      antigravitySessionMeta(initializeResult, eager),
    // Resume does not replay history; a failed resume is an error, never a silent new session.
    resumeMethod: "resume",
    resumeFailurePolicy: "fail",
    captureRawPermissionRequests: shared.captureRawPermissionRequests ?? true,
    ...(onElicitation
      ? { extRequestHandlers: { [ANTIGRAVITY_ELICITATION_METHOD]: onElicitation } }
      : {}),
  };
}

export const makeAntigravityAcpRuntime = Effect.fn("makeAntigravityAcpRuntime")(function* (
  input: AntigravityAcpRuntimeInput,
): Effect.fn.Return<AcpSessionRuntimeShape, EffectAcpErrors.AcpError, Scope.Scope> {
  const { childProcessSpawner, ...options } = input;
  const context = yield* Layer.build(
    AcpSessionRuntime.layer(buildAntigravityAcpRuntimeOptions(options)).pipe(
      Layer.provide(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, childProcessSpawner)),
    ),
  );
  return yield* Effect.service(AcpSessionRuntime).pipe(Effect.provide(context));
});

const NO_BROWSER_PREFIX = "No browser is available here";

const isRequestError = Schema.is(EffectAcpErrors.AcpRequestError);
const isTransportError = Schema.is(EffectAcpErrors.AcpTransportError);

/**
 * `-32000` "Authentication required" (any session call while signed out) or `-32603`
 * "No browser is available here…" (`authenticate` under the fake SSH_CONNECTION), per G4.
 */
export function isAntigravitySignInRequiredError(error: unknown): boolean {
  return (
    isRequestError(error) &&
    (error.code === -32000 ||
      (error.code === -32603 && error.errorMessage.startsWith(NO_BROWSER_PREFIX)))
  );
}

/**
 * The shapes agy 1.6.1 returns for a session it cannot resume: `-32603` "Failed to read
 * session…" (unknown or deleted id) or `-32002` "Session not found" (G8). Callers that know they
 * were resuming should treat any resume failure as session-dead, not only these.
 */
export function isAntigravityUnknownSessionError(error: unknown): boolean {
  return (
    isRequestError(error) &&
    (error.code === -32002 ||
      (error.code === -32603 && error.errorMessage.startsWith("Failed to read session")))
  );
}

export type AntigravityStartFailure =
  | "sign-in-required"
  | "authenticate-timeout"
  | "unknown-session"
  | "other";

export function classifyAntigravityStartFailure(error: unknown): AntigravityStartFailure {
  if (isAntigravitySignInRequiredError(error)) return "sign-in-required";
  if (isTransportError(error) && isAcpAuthenticateTimeoutError(error)) {
    return "authenticate-timeout";
  }
  if (isAntigravityUnknownSessionError(error)) return "unknown-session";
  return "other";
}
