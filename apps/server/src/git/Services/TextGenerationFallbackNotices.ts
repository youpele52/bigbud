import type { ModelSelection } from "@bigbud/contracts";
import type { TextGenerationFallbackNotice } from "@bigbud/contracts/server/metadataWarnings.ts";
import { Context, type Effect } from "effect";

/** In-memory queue of "your text generation model failed; a fallback was used" notices. */
export interface TextGenerationFallbackNoticesShape {
  readonly report: (input: {
    readonly failed: ModelSelection;
    readonly used: ModelSelection;
  }) => Effect.Effect<void>;
  /** Removes and returns pending notices, so each is shown in one window only. */
  readonly claim: Effect.Effect<ReadonlyArray<TextGenerationFallbackNotice>>;
}

export class TextGenerationFallbackNotices extends Context.Service<
  TextGenerationFallbackNotices,
  TextGenerationFallbackNoticesShape
>()("bigbud/git/Services/TextGenerationFallbackNotices") {}
