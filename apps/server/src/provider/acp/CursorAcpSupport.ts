import type { CursorSettings } from "@bigbud/contracts/core/settings.ts";
import type { CursorModelOptions } from "@bigbud/contracts/core/model.ts";
import { type Duration, Effect, Layer, Scope } from "effect";
import { ChildProcessSpawner } from "effect/process";
import type * as EffectAcpErrors from "effect-acp/errors";

import {
  findCursorModelConfigOption,
  flattenSessionConfigSelectOptions,
} from "../Layers/Cursor/Provider.config.ts";
import {
  CURSOR_PARAMETERIZED_MODEL_PICKER_CAPABILITIES,
  resolveCursorAcpBaseModelId,
  resolveCursorAcpConfigUpdates,
} from "../Layers/Cursor/Provider.ts";
import {
  type CursorHost,
  DEFAULT_CURSOR_HOST,
  resolveCursorHost,
} from "../Layers/Cursor/Provider.host.ts";
import {
  AcpSessionRuntime,
  type AcpSessionRuntimeOptions,
  type AcpSessionRuntimeShape,
  type AcpSpawnInput,
} from "./AcpSessionRuntime.ts";
import { grokSubagentDialect } from "./GrokBuildAcpExtension.subagents.ts";

import { applyExactDelegatedAcpEffort, ExactDelegatedAcpEffort } from "./acpSessionEffort.ts";

type CursorAcpRuntimeCursorSettings = Pick<CursorSettings, "apiEndpoint" | "binaryPath">;

export interface CursorAcpRuntimeInput extends Omit<
  AcpSessionRuntimeOptions,
  "authMethodId" | "authenticateTimeout" | "resumeFailurePolicy" | "spawn"
> {
  readonly childProcessSpawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly cursorSettings: CursorAcpRuntimeCursorSettings | null | undefined;
  readonly mcpServers?: ReadonlyArray<import("effect-acp/schema").McpServer>;
  readonly spawnCwd?: string;
  /** Resolved from `binaryPath --version` when omitted. */
  readonly host?: CursorHost;
}

export interface CursorAcpModelSelectionErrorContext {
  readonly cause: EffectAcpErrors.AcpError;
  readonly step: "set-config-option" | "set-model";
  readonly configId?: string;
}

/** Legacy Cursor CLI's ACP auth method. */
export const CURSOR_LEGACY_AUTH_METHOD_ID = "cursor_login";
/** The only method Grok Build 2.x advertises signed out (plan L5). */
export const GROK_BUILD_AUTH_METHOD_ID = "grok.com";
/**
 * Signed out, Grok's `authenticate` never answers (plan L11), so a Grok start must be bounded.
 * The legacy CLI answers at once either way and keeps its unbounded behaviour.
 */
export const GROK_BUILD_AUTHENTICATE_TIMEOUT: Duration.Input = "30 seconds";

export function cursorBinaryPath(
  cursorSettings: CursorAcpRuntimeCursorSettings | null | undefined,
): string {
  return cursorSettings?.binaryPath || "agent";
}

/**
 * Legacy: `agent [-e <endpoint>] --trust acp`. Grok Build: `grok --no-auto-update agent stdio`
 * (docs.grok.com headless-scripting#acp); Grok rejects `-e` (plan L6), so the endpoint is dropped
 * and the status probe warns instead.
 */
export function buildCursorAcpSpawnInput(
  cursorSettings: CursorAcpRuntimeCursorSettings | null | undefined,
  cwd: string,
  host: CursorHost = DEFAULT_CURSOR_HOST,
): AcpSpawnInput {
  const command = cursorBinaryPath(cursorSettings);
  if (host === "grok-unified") {
    return { command, args: ["--no-auto-update", "agent", "stdio"], cwd };
  }
  const endpoint = cursorSettings?.apiEndpoint?.trim();
  return {
    command,
    args: [...(endpoint ? (["-e", endpoint] as const) : []), "--trust", "acp"],
    cwd,
  };
}

/**
 * Per-host runtime options. Auth: the preferred method and bound (the runtime still falls back
 * to the first advertised method). Resume: Grok Build fails a reopen it cannot do, so a thread
 * never silently loses its history; the legacy CLI keeps today's fresh-session fallback.
 */
export function cursorAcpHostOptions(
  host: CursorHost,
): Pick<AcpSessionRuntimeOptions, "authMethodId" | "authenticateTimeout" | "resumeFailurePolicy"> {
  return host === "grok-unified"
    ? {
        authMethodId: GROK_BUILD_AUTH_METHOD_ID,
        authenticateTimeout: GROK_BUILD_AUTHENTICATE_TIMEOUT,
        resumeFailurePolicy: "fail",
      }
    : { authMethodId: CURSOR_LEGACY_AUTH_METHOD_ID };
}

/**
 * Client capabilities per host. Only Grok Build opts in to subagents; the legacy CLI's
 * `initialize` payload stays exactly as before and it shows none.
 */
export function cursorAcpSubagentOptions(
  host: CursorHost,
  clientCapabilities: AcpSessionRuntimeOptions["clientCapabilities"],
): Pick<AcpSessionRuntimeOptions, "clientCapabilities" | "vendorSubagents"> {
  const capabilities = {
    ...CURSOR_PARAMETERIZED_MODEL_PICKER_CAPABILITIES,
    ...clientCapabilities,
  };
  return host === "grok-unified"
    ? {
        clientCapabilities: { ...capabilities, subagents: {} },
        vendorSubagents: grokSubagentDialect,
      }
    : { clientCapabilities: capabilities };
}

export const makeCursorAcpRuntime = (
  input: CursorAcpRuntimeInput,
): Effect.Effect<AcpSessionRuntimeShape, EffectAcpErrors.AcpError, Scope.Scope> =>
  Effect.gen(function* () {
    const { host: inputHost, ...options } = input;
    const host =
      inputHost ??
      (yield* resolveCursorHost(cursorBinaryPath(input.cursorSettings), input.childProcessSpawner));
    const acpContext = yield* Layer.build(
      AcpSessionRuntime.layer({
        ...options,
        spawn: buildCursorAcpSpawnInput(input.cursorSettings, input.spawnCwd ?? input.cwd, host),
        ...cursorAcpHostOptions(host),
        ...cursorAcpSubagentOptions(host, input.clientCapabilities),
        ...(input.mcpServers ? { mcpServers: input.mcpServers } : {}),
      }).pipe(
        Layer.provide(
          Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, input.childProcessSpawner),
        ),
      ),
    );
    return yield* Effect.service(AcpSessionRuntime).pipe(Effect.provide(acpContext));
  });

/**
 * One-shot Cursor ACP use: the agent lives only for `use`. However `use` ends (success, failure,
 * interruption, an outer timeout), its scope is closed, which kills the agent's process group with
 * the bounded release (`AcpChildProcessRelease`). The close runs in a detached fiber, so the
 * agent's teardown (up to a few seconds for a worker that ignores SIGTERM) neither delays the
 * result nor counts against the caller's timeout. Prefer this over `makeCursorAcpRuntime` unless
 * the runtime must outlive the caller (sessions).
 */
export const withCursorAcpRuntime = <A, E, R>(
  input: CursorAcpRuntimeInput,
  use: (runtime: AcpSessionRuntimeShape) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E | EffectAcpErrors.AcpError, Exclude<R, Scope.Scope>> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const exit = yield* restore(
        makeCursorAcpRuntime(input).pipe(
          Effect.flatMap(use),
          Effect.provideService(Scope.Scope, scope),
        ),
      ).pipe(Effect.exit);
      yield* Effect.forkDetach(Scope.close(scope, exit));
      return yield* exit;
    }),
  );

interface CursorAcpModelSelectionRuntime {
  readonly getConfigOptions: AcpSessionRuntimeShape["getConfigOptions"];
  readonly setConfigOption: (
    configId: string,
    value: string | boolean,
  ) => Effect.Effect<unknown, EffectAcpErrors.AcpError>;
  readonly setModel: (model: string) => Effect.Effect<unknown, EffectAcpErrors.AcpError>;
}

export function applyCursorAcpModelSelection<E>(input: {
  readonly runtime: CursorAcpModelSelectionRuntime;
  readonly model: string | null | undefined;
  readonly modelOptions: CursorModelOptions | null | undefined;
  readonly mapError: (context: CursorAcpModelSelectionErrorContext) => E;
  /**
   * Grok Build rejects model ids it does not advertise (for example bigbud's
   * Claude defaults), so on that host an unlisted model keeps the session's
   * current one instead of failing the turn.
   */
  readonly host?: CursorHost;
}): Effect.Effect<void, E> {
  return Effect.gen(function* () {
    const model = resolveCursorAcpBaseModelId(input.model);
    const unavailable =
      input.host === "grok-unified"
        ? grokUnavailableModel(yield* input.runtime.getConfigOptions, input.model, model)
        : undefined;
    if (unavailable) {
      yield* Effect.logWarning(
        "Grok Build does not offer the requested model; keeping its current one.",
        {
          requested: model,
          available: unavailable,
        },
      );
    } else {
      yield* input.runtime.setModel(model).pipe(
        Effect.mapError((cause) =>
          input.mapError({
            cause,
            step: "set-model",
          }),
        ),
      );
    }

    const exactEffort = yield* ExactDelegatedAcpEffort;
    const configUpdates = resolveCursorAcpConfigUpdates(
      yield* input.runtime.getConfigOptions,
      exactEffort === undefined
        ? input.modelOptions
        : { ...input.modelOptions, reasoning: undefined },
    );
    for (const update of configUpdates) {
      yield* input.runtime.setConfigOption(update.configId, update.value).pipe(
        Effect.mapError((cause) =>
          input.mapError({
            cause,
            step: "set-config-option",
            configId: update.configId,
          }),
        ),
      );
    }
    if (exactEffort !== undefined) {
      yield* applyExactDelegatedAcpEffort(input.runtime, exactEffort).pipe(
        Effect.mapError((cause) => input.mapError({ cause, step: "set-config-option" })),
      );
    }
  });
}

/** Advertised model ids when `requested` is not among them; undefined when it is or none are listed. */
export function grokUnavailableModel(
  configOptions: ReadonlyArray<import("effect-acp/schema").SessionConfigOption>,
  rawModel: string | null | undefined,
  baseModel: string,
): ReadonlyArray<string> | undefined {
  const available = flattenSessionConfigSelectOptions(
    findCursorModelConfigOption(configOptions),
  ).map((option) => option.value);
  if (available.length === 0) return undefined;
  const raw = rawModel?.trim();
  return available.includes(baseModel) || (raw !== undefined && available.includes(raw))
    ? undefined
    : available;
}
