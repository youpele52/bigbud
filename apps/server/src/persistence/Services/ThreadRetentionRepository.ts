import * as Context from "effect/Context";

import type { ThreadRetentionRepositoryShape } from "./ThreadRetentionRepository.shape.ts";

export * from "./ThreadRetentionRepository.models.ts";
export type * from "./ThreadRetentionRepository.shape.ts";

export class ThreadRetentionRepository extends Context.Service<
  ThreadRetentionRepository,
  ThreadRetentionRepositoryShape
>()("t3/persistence/Services/ThreadRetentionRepository") {}
