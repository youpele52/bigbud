import type { ModelSelection } from "@bigbud/contracts";
import { Effect, Option } from "effect";

import { RecentSuccessfulModel } from "../Services/RecentSuccessfulModel.ts";
import { TextGenerationFallbackNotices } from "../Services/TextGenerationFallbackNotices.ts";

/** The recent success in any thread, when the service is provided (absent in narrow tests). */
export const recentSuccessfulModel: Effect.Effect<ModelSelection | null> = Effect.serviceOption(
  RecentSuccessfulModel,
).pipe(
  Effect.flatMap((recent) => (Option.isSome(recent) ? recent.value.get : Effect.succeed(null))),
);

/**
 * The model an internal operation starts with: the set text generation model, else the model
 * most recently successful in any thread, else this thread's own last success. The router
 * still falls back through the rest of that chain on failure.
 */
export const effectiveTextGenerationModel = (
  setting: ModelSelection | null | undefined,
  threadSuccessful?: ModelSelection | null,
): Effect.Effect<ModelSelection | null> =>
  setting
    ? Effect.succeed(setting)
    : recentSuccessfulModel.pipe(Effect.map((recent) => recent ?? threadSuccessful ?? null));

export const NO_TEXT_GENERATION_MODEL =
  "No text generation model is available yet. Finish a chat turn first, or choose one in Settings → AI.";

/** Report a recovered failure of the set model, when the notice service is provided. */
export const reportTextGenerationFallback = (input: {
  readonly failed: ModelSelection;
  readonly used: ModelSelection;
}): Effect.Effect<void> =>
  Effect.serviceOption(TextGenerationFallbackNotices).pipe(
    Effect.flatMap((notices) =>
      Option.isSome(notices) ? notices.value.report(input) : Effect.void,
    ),
  );
