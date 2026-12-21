/**
 * Model discovery in a throwaway session inside bigbud's private profile (plan Phase 3,
 * provider snapshot behaviour 5).
 *
 * Adapted from upstream t3code `Drivers/AntigravityDriver.ts` (`refreshModels`, probe in a
 * temporary directory with cleanup). The session runs in a unique directory under
 * `<profile>/probes/` with no MCP servers; each listed model is selected once to read its
 * `thought_level` values, the original model is restored, the process is stopped, and the
 * probe's native session files are deleted (G9). Never runs in the user's own `agy` profile.
 *
 * @module AntigravityProvider.discovery
 */
import { Effect, FileSystem, Path, Ref } from "effect";
import type { ChildProcessSpawner } from "effect/process";
import type * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/schema";

import { makeAntigravityAcpRuntime } from "../../acp/AntigravityAcpSupport.ts";
import {
  antigravityCurrentModel,
  antigravityListedModels,
  ANTIGRAVITY_MODEL_CONFIG_ID,
} from "../../acp/AntigravityAcpSupport.model.ts";
import { prepareAntigravityProfile } from "../../acp/AntigravityAcpSupport.profile.ts";
import {
  makeAntigravityProbeDirectory,
  removeAntigravityProbeSession,
} from "../../acp/AntigravitySessionFiles.ts";
import type { AcpSessionRuntimeShape } from "../../acp/AcpSessionRuntime.ts";
import { buildAntigravityCatalog, type AntigravityModelCatalog } from "./Provider.models.ts";

type ConfigOptions = ReadonlyArray<EffectAcpSchema.SessionConfigOption>;

export interface AntigravityDiscoveryInput {
  readonly binaryPath: string | null | undefined;
  readonly profileDirectory: string;
  readonly childProcessSpawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly userHome?: string;
  readonly baseEnv?: NodeJS.ProcessEnv;
  /** Replaceable in tests; defaults to `makeAntigravityAcpRuntime`. */
  readonly makeRuntime?: typeof makeAntigravityAcpRuntime;
}

/** Reads every listed model's levels from one started runtime, then restores the original. */
export const readAntigravityCatalog = Effect.fn("readAntigravityCatalog")(function* (
  runtime: Pick<AcpSessionRuntimeShape, "start" | "setConfigOption">,
  onSessionId: (sessionId: string) => Effect.Effect<void>,
): Effect.fn.Return<AntigravityModelCatalog, EffectAcpErrors.AcpError> {
  const started = yield* runtime.start();
  yield* onSessionId(started.sessionId);
  const initial: ConfigOptions = started.sessionSetupResult.configOptions ?? [];
  const original = antigravityCurrentModel(initial);
  const perModel = new Map<string, ConfigOptions>();
  for (const { value } of antigravityListedModels(initial)) {
    if (value === original) continue;
    // A model the account cannot use is refused (-32602); keep it listed with unknown levels.
    const response = yield* runtime.setConfigOption(ANTIGRAVITY_MODEL_CONFIG_ID, value).pipe(
      Effect.map((result) => result.configOptions ?? []),
      Effect.catchTag("AcpRequestError", (cause) =>
        Effect.logWarning("Antigravity model refused during discovery", {
          model: value,
          cause: cause.message,
        }).pipe(Effect.as(undefined)),
      ),
    );
    if (response !== undefined) perModel.set(value, response);
  }
  if (original !== undefined && perModel.size > 0) {
    yield* runtime.setConfigOption(ANTIGRAVITY_MODEL_CONFIG_ID, original);
  }
  return buildAntigravityCatalog(initial, perModel);
});

export const discoverAntigravityModels = Effect.fn("discoverAntigravityModels")(function* (
  input: AntigravityDiscoveryInput,
) {
  const profile = yield* prepareAntigravityProfile({
    profileDirectory: input.profileDirectory,
    ...(input.userHome ? { userHome: input.userHome } : {}),
  });
  const probeDirectory = yield* makeAntigravityProbeDirectory(profile.profileDirectory);
  const sessionId = yield* Ref.make<string | undefined>(undefined);
  const makeRuntime = input.makeRuntime ?? makeAntigravityAcpRuntime;
  return yield* makeRuntime({
    childProcessSpawner: input.childProcessSpawner,
    binaryPath: input.binaryPath,
    profileDirectory: profile.profileDirectory,
    cwd: probeDirectory,
    mcpServers: [],
    ...(input.baseEnv ? { baseEnv: input.baseEnv } : {}),
  }).pipe(
    Effect.flatMap((runtime) => readAntigravityCatalog(runtime, (id) => Ref.set(sessionId, id))),
    // The scope closes (stopping agy) before its session files are deleted.
    Effect.scoped,
    Effect.ensuring(
      Ref.get(sessionId).pipe(
        Effect.flatMap((id) =>
          removeAntigravityProbeSession({
            profileDirectory: profile.profileDirectory,
            probeDirectory,
            sessionId: id,
          }),
        ),
      ),
    ),
  );
});

export type AntigravityDiscoveryRequirements = FileSystem.FileSystem | Path.Path;
