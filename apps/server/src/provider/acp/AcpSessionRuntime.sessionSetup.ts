import { Effect, Exit } from "effect";
import type * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/schema";

/** How a saved session is reopened: ACP `session/load` (replays history) or `session/resume`. */
export type AcpResumeMethod = "load" | "resume";

/** What happens when reopening a saved session fails. */
export type AcpResumeFailurePolicy = "create-new" | "fail";

export type AcpSessionMetaBuilder = (
  initializeResult: EffectAcpSchema.InitializeResponse,
) => Record<string, unknown> | undefined;

export interface AcpSessionSetupOptions {
  readonly cwd: string;
  readonly resumeSessionId?: string;
  readonly mcpServers?: ReadonlyArray<EffectAcpSchema.McpServer>;
  /** Default `"load"`. */
  readonly resumeMethod?: AcpResumeMethod;
  /** Default `"create-new"`: a failed reopen silently starts a new session. */
  readonly resumeFailurePolicy?: AcpResumeFailurePolicy;
  /** When set and it returns a record, `_meta` is sent on `session/new`, `/load` and `/resume`. */
  readonly sessionMeta?: AcpSessionMetaBuilder;
}

export interface AcpSessionSetupAgent {
  readonly loadSession: (
    payload: EffectAcpSchema.LoadSessionRequest,
  ) => Effect.Effect<EffectAcpSchema.LoadSessionResponse, EffectAcpErrors.AcpError>;
  readonly resumeSession: (
    payload: EffectAcpSchema.ResumeSessionRequest,
  ) => Effect.Effect<EffectAcpSchema.ResumeSessionResponse, EffectAcpErrors.AcpError>;
  readonly createSession: (
    payload: EffectAcpSchema.NewSessionRequest,
  ) => Effect.Effect<EffectAcpSchema.NewSessionResponse, EffectAcpErrors.AcpError>;
}

export type AcpRunLoggedRequest = <A>(
  method: string,
  payload: unknown,
  effect: Effect.Effect<A, EffectAcpErrors.AcpError>,
) => Effect.Effect<A, EffectAcpErrors.AcpError>;

export interface AcpSessionSetupResult {
  readonly sessionId: string;
  readonly sessionSetupResult:
    | EffectAcpSchema.LoadSessionResponse
    | EffectAcpSchema.NewSessionResponse
    | EffectAcpSchema.ResumeSessionResponse;
}

export function loadOrCreateSession(
  options: AcpSessionSetupOptions,
  agent: AcpSessionSetupAgent,
  initializeResult: EffectAcpSchema.InitializeResponse,
  runLoggedRequest: AcpRunLoggedRequest,
): Effect.Effect<AcpSessionSetupResult, EffectAcpErrors.AcpError> {
  const meta = options.sessionMeta?.(initializeResult);
  const metaField = meta ? { _meta: meta } : {};
  const createSession = () => {
    const createPayload = {
      cwd: options.cwd,
      mcpServers: options.mcpServers ?? [],
      ...metaField,
    } satisfies EffectAcpSchema.NewSessionRequest;
    return runLoggedRequest("session/new", createPayload, agent.createSession(createPayload)).pipe(
      Effect.map(
        (sessionSetupResult): AcpSessionSetupResult => ({
          sessionId: sessionSetupResult.sessionId,
          sessionSetupResult,
        }),
      ),
    );
  };

  const resumedSessionId = options.resumeSessionId;
  if (!resumedSessionId) {
    return createSession();
  }
  const reopenPayload = {
    sessionId: resumedSessionId,
    cwd: options.cwd,
    mcpServers: options.mcpServers ?? [],
    ...metaField,
  } satisfies EffectAcpSchema.LoadSessionRequest & EffectAcpSchema.ResumeSessionRequest;
  const reopen: Effect.Effect<
    AcpSessionSetupResult["sessionSetupResult"],
    EffectAcpErrors.AcpError
  > =
    options.resumeMethod === "resume"
      ? runLoggedRequest("session/resume", reopenPayload, agent.resumeSession(reopenPayload))
      : runLoggedRequest("session/load", reopenPayload, agent.loadSession(reopenPayload));
  return reopen.pipe(
    Effect.exit,
    Effect.flatMap((reopened): Effect.Effect<AcpSessionSetupResult, EffectAcpErrors.AcpError> => {
      if (Exit.isSuccess(reopened)) {
        return Effect.succeed({ sessionId: resumedSessionId, sessionSetupResult: reopened.value });
      }
      if (options.resumeFailurePolicy === "fail") {
        return Effect.failCause(reopened.cause);
      }
      return createSession();
    }),
  );
}
