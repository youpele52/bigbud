import type { ModelSelection } from "@bigbud/contracts";
import { Context, type Effect } from "effect";

/**
 * The model most recently used successfully in any thread (a completed chat turn or an
 * internal text-generation call). It is the automatic text generation model when none is
 * set, and the first fallback when the set one fails.
 */
export interface RecentSuccessfulModelShape {
  /** In-memory read; never touches the database or disk. */
  readonly get: Effect.Effect<ModelSelection | null>;
  /** Remember a success. Persistence is best-effort and never fails the caller. */
  readonly record: (selection: ModelSelection) => Effect.Effect<void>;
}

export class RecentSuccessfulModel extends Context.Service<
  RecentSuccessfulModel,
  RecentSuccessfulModelShape
>()("bigbud/git/Services/RecentSuccessfulModel") {}
