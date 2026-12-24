import { Context } from "effect";
import type { Effect, Scope } from "effect";

export interface ChildAccessSyncReactorShape {
  readonly start: () => Effect.Effect<void, never, Scope.Scope>;
}

/** Keeps following children's access in step with their parent (child-access-follows-parent). */
export class ChildAccessSyncReactor extends Context.Service<
  ChildAccessSyncReactor,
  ChildAccessSyncReactorShape
>()("bigbud/orchestration/Services/ChildAccessSyncReactor") {}
