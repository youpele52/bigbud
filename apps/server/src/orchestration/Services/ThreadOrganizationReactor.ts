import { Context } from "effect";
import type { Effect, Scope } from "effect";

export interface ThreadOrganizationReactorShape {
  readonly start: () => Effect.Effect<void, never, Scope.Scope>;
}

/** Applies Inyosira organization reactions to accepted domain events. */
export class ThreadOrganizationReactor extends Context.Service<
  ThreadOrganizationReactor,
  ThreadOrganizationReactorShape
>()("bigbud/orchestration/Services/ThreadOrganizationReactor") {}
