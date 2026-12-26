import { Duration, Equal, Effect } from "effect";
import { TextGenerationError, type ModelSelection } from "@bigbud/contracts";

import { NO_TEXT_GENERATION_MODEL } from "./InternalTextGeneration.effective.ts";

/**
 * Up to three distinct pairs, in order: the set text generation model (or, when unset, the
 * model most recently successful in any thread), that recent model, then this thread's own
 * last successful model.
 */
export function internalTextGenerationCandidates(
  preference: ModelSelection | null,
  successful: ModelSelection | null | undefined,
  recent?: ModelSelection | null,
): ReadonlyArray<ModelSelection> {
  const candidates = [preference ?? recent, recent, successful].filter(
    (selection): selection is ModelSelection => selection != null,
  );
  return candidates.filter(
    (selection, index) =>
      !candidates
        .slice(0, index)
        .some(
          (previous) =>
            previous.provider === selection.provider &&
            previous.model === selection.model &&
            Equal.equals(
              "subProviderID" in previous ? previous.subProviderID : undefined,
              "subProviderID" in selection ? selection.subProviderID : undefined,
            ),
        ),
  );
}

const notModelFaults = new WeakSet<TextGenerationError>();

/**
 * A failure that says nothing about the model's health: it was never called (disabled,
 * unsupported, mid-update) or merely slower than the fallback cap. Never reported to the user.
 */
export function notModelFaultError(
  fields: ConstructorParameters<typeof TextGenerationError>[0],
): TextGenerationError {
  const error = new TextGenerationError(fields);
  notModelFaults.add(error);
  return error;
}

export const isNotModelFault = (error: TextGenerationError): boolean => notModelFaults.has(error);

/** Typed failures may fall through once; interruption and defects never retry. */
export function runInternalTextGeneration<A>(input: {
  readonly operation: string;
  readonly preference: ModelSelection | null;
  readonly successful?: ModelSelection | null;
  readonly recent?: ModelSelection | null;
  /** Caps every attempt except the last; a timed-out attempt falls through like a failure. */
  readonly fallbackAfterMs?: number | undefined;
  readonly generate: (selection: ModelSelection) => Effect.Effect<A, TextGenerationError>;
  /** A fallback succeeded after the user's set model failed with `failure`. */
  readonly onPreferenceFallback?: (input: {
    readonly failed: ModelSelection;
    readonly used: ModelSelection;
    readonly failure: TextGenerationError;
  }) => Effect.Effect<void>;
}): Effect.Effect<A, TextGenerationError> {
  const candidates = internalTextGenerationCandidates(
    input.preference,
    input.successful,
    input.recent,
  );
  const attempt = (
    index: number,
    firstFailure?: TextGenerationError,
  ): Effect.Effect<A, TextGenerationError> => {
    const selection = candidates[index];
    if (!selection) {
      return Effect.fail(
        new TextGenerationError({
          operation: input.operation,
          detail: NO_TEXT_GENERATION_MODEL,
        }),
      );
    }
    const capped =
      input.fallbackAfterMs !== undefined && index + 1 < candidates.length
        ? input.generate(selection).pipe(
            Effect.timeoutOrElse({
              duration: Duration.millis(input.fallbackAfterMs),
              orElse: () =>
                Effect.fail(
                  notModelFaultError({
                    operation: input.operation,
                    detail: `No answer within ${input.fallbackAfterMs} ms.`,
                    kind: "provider",
                  }),
                ),
            }),
          )
        : input.generate(selection);
    return capped.pipe(
      Effect.tap(() =>
        index > 0 && input.preference && firstFailure && input.onPreferenceFallback
          ? input.onPreferenceFallback({
              failed: input.preference,
              used: selection,
              failure: firstFailure,
            })
          : Effect.void,
      ),
      Effect.catch((error) =>
        Effect.logWarning("internal text generation attempt failed", {
          operation: input.operation,
          provider: selection.provider,
          model: selection.model,
          attempt: index + 1,
          detail: error.detail,
        }).pipe(
          Effect.andThen(
            // Invalid inputs cannot become valid by charging another provider.
            index + 1 < candidates.length &&
              error.kind !== "invalid-input" &&
              error.kind !== "cancelled" &&
              error.kind !== "uncertain" &&
              !/invalid input|empty (?:message|transcript)|must provide|cancel(?:led|ed|lation)|abort(?:ed)?/i.test(
                error.detail,
              )
              ? attempt(index + 1, firstFailure ?? error)
              : Effect.fail(error),
          ),
        ),
      ),
    );
  };
  return attempt(0);
}
