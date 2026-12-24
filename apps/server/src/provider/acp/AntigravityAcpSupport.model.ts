/**
 * Antigravity model and thinking-level selection over ACP config options.
 *
 * Adapted from upstream t3code `acp/AntigravityConfig.ts` (`antigravityModelOptions`,
 * `antigravityThinkingConfig`) and `acp/AntigravityAcpSupport.ts`
 * (`applyAntigravityAcpModelSelection`). The live catalog is authoritative: an unlisted model
 * fails before the prompt (no Devin-style silent fallback), and the `default` sentinel sends
 * nothing and reports the agent's real current model. The 1.3 legacy family is not carried over.
 *
 * @module AntigravityAcpSupport.model
 */
import { DEFAULT_MODEL_BY_PROVIDER, type AntigravityModelOptions } from "@bigbud/contracts";
import { Effect } from "effect";
import * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/schema";

import type { AcpSessionRuntimeShape } from "./AcpSessionRuntime.ts";
import {
  applyExactDelegatedAcpEffort,
  ExactDelegatedAcpEffort,
  flattenAcpSessionConfigSelectOptions,
  resolveAcpEffortChoice,
  type AcpSessionSelectOption,
} from "./acpSessionEffort.ts";

/** Never sent as a native id (Phase 1). */
export const ANTIGRAVITY_DEFAULT_MODEL_SENTINEL = DEFAULT_MODEL_BY_PROVIDER.antigravity;
export const ANTIGRAVITY_MODEL_CONFIG_ID = "model";
export const ANTIGRAVITY_THOUGHT_LEVEL_CONFIG_ID = "thought_level";

type ConfigOptions = ReadonlyArray<EffectAcpSchema.SessionConfigOption>;

export function antigravityModelConfigOption(
  configOptions: ConfigOptions | null | undefined,
): EffectAcpSchema.SessionConfigOption | undefined {
  const option = configOptions?.find(
    (candidate) => candidate.id === ANTIGRAVITY_MODEL_CONFIG_ID || candidate.category === "model",
  );
  return option?.type === "select" ? option : undefined;
}

/** Model choices with option groups flattened; distinct ids are never merged. */
export function antigravityListedModels(
  configOptions: ConfigOptions | null | undefined,
): ReadonlyArray<AcpSessionSelectOption> {
  return flattenAcpSessionConfigSelectOptions(antigravityModelConfigOption(configOptions)).filter(
    (entry) => entry.value.length > 0,
  );
}

export function antigravityCurrentModel(
  configOptions: ConfigOptions | null | undefined,
): string | undefined {
  const option = antigravityModelConfigOption(configOptions);
  return option?.type === "select" ? option.currentValue?.trim() || undefined : undefined;
}

/** The selected model's `thought_level` option; levels vary per model and can disappear. */
export function antigravityThinkingConfigOption(
  configOptions: ConfigOptions | null | undefined,
): EffectAcpSchema.SessionConfigOption | undefined {
  const option = configOptions?.find(
    (candidate) =>
      candidate.category === ANTIGRAVITY_THOUGHT_LEVEL_CONFIG_ID ||
      candidate.id === ANTIGRAVITY_THOUGHT_LEVEL_CONFIG_ID,
  );
  return option?.type === "select" ? option : undefined;
}

export function isAntigravityDefaultModel(model: string | null | undefined): boolean {
  const trimmed = model?.trim();
  return !trimmed || trimmed === ANTIGRAVITY_DEFAULT_MODEL_SENTINEL;
}

export interface AntigravityModelSelectionErrorContext {
  readonly cause: EffectAcpErrors.AcpError;
  readonly step: "unlisted-model" | "set-model" | "set-thought-level";
}

export interface AntigravityModelSelectionResult {
  /** The model the agent reports after selection (the real one for the sentinel). */
  readonly model: string | undefined;
  readonly thinkingLevel: string | undefined;
}

type SelectionRuntime = Pick<AcpSessionRuntimeShape, "getConfigOptions" | "setModel"> & {
  readonly setConfigOption: (
    configId: string,
    value: string,
  ) => Effect.Effect<unknown, EffectAcpErrors.AcpError>;
};

/** An unlisted model is refused before any prompt is sent. */
export function antigravityUnlistedModelError(model: string): EffectAcpErrors.AcpRequestError {
  return EffectAcpErrors.AcpRequestError.invalidParams(
    `Antigravity model '${model}' is not available for this account. Select a listed model; the message was not submitted.`,
  );
}

/**
 * Selects the model (unless it is the sentinel or already current), then the thinking level
 * from the levels the selected model reports. Also used after a resume to re-apply the saved
 * selection, since agy does not restore config on load or resume (#1460).
 */
export const applyAntigravityModelSelection = Effect.fn("applyAntigravityModelSelection")(
  function* <E>(input: {
    readonly runtime: SelectionRuntime;
    readonly model: string | null | undefined;
    readonly modelOptions?: AntigravityModelOptions | null | undefined;
    readonly mapError: (context: AntigravityModelSelectionErrorContext) => E;
  }): Effect.fn.Return<AntigravityModelSelectionResult, E> {
    const initial = yield* input.runtime.getConfigOptions;
    const current = antigravityCurrentModel(initial);
    const requested = input.model?.trim();
    let selected = current;
    if (!isAntigravityDefaultModel(requested) && requested !== undefined) {
      if (!antigravityListedModels(initial).some((entry) => entry.value === requested)) {
        return yield* Effect.fail(
          input.mapError({
            cause: antigravityUnlistedModelError(requested),
            step: "unlisted-model",
          }),
        );
      }
      if (requested !== current) {
        yield* input.runtime
          .setModel(requested)
          .pipe(Effect.mapError((cause) => input.mapError({ cause, step: "set-model" })));
      }
      selected = requested;
    }

    // The level control belongs to the model just selected, so read it again.
    const options = yield* input.runtime.getConfigOptions;
    const exact = yield* ExactDelegatedAcpEffort;
    if (exact !== undefined) {
      yield* applyExactDelegatedAcpEffort(input.runtime, exact, selected !== undefined).pipe(
        Effect.mapError((cause) => input.mapError({ cause, step: "set-thought-level" })),
      );
    } else {
      const thinking = antigravityThinkingConfigOption(options);
      const value = resolveAcpEffortChoice(thinking, input.modelOptions?.reasoning);
      if (thinking && value && thinking.type === "select" && thinking.currentValue !== value) {
        yield* input.runtime
          .setConfigOption(thinking.id, value)
          .pipe(Effect.mapError((cause) => input.mapError({ cause, step: "set-thought-level" })));
      } else if (input.modelOptions?.reasoning && !value) {
        yield* Effect.logWarning("Antigravity thinking level not offered for model, skipping", {
          model: selected,
          requested: input.modelOptions.reasoning,
        });
      }
    }

    const final = yield* input.runtime.getConfigOptions;
    const thinking = antigravityThinkingConfigOption(final);
    return {
      model: antigravityCurrentModel(final) ?? selected,
      thinkingLevel: thinking?.type === "select" ? thinking.currentValue : undefined,
    };
  },
);
