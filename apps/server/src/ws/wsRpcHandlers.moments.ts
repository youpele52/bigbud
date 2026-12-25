import { MOMENTS_WS_METHODS, type MomentsPoolEvent } from "@bigbud/contracts/server/rpc.moments";
import { Effect, Option, Stream } from "effect";

import { MomentsPool } from "../moments/Services/MomentsPool.ts";
import { observeRpcStream } from "../observability/RpcInstrumentation.ts";

/** A runtime without the moments layer serves an empty pool instead of failing. */
const emptyPool: Stream.Stream<MomentsPoolEvent> = Stream.concat(
  Stream.make({ moments: [] }),
  Stream.never,
);

/** The resolved moments pool for desktop and mobile web: the current pool, then each change. */
export const makeWsRpcMomentsHandlers = Effect.gen(function* () {
  const pool = yield* Effect.serviceOption(MomentsPool);
  return {
    [MOMENTS_WS_METHODS.subscribe]: (_input: unknown) =>
      observeRpcStream(
        MOMENTS_WS_METHODS.subscribe,
        Option.isSome(pool) ? pool.value.changes : emptyPool,
        { "rpc.aggregate": "moments" },
      ),
  };
});
