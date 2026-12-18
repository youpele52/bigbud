import { Data, ServiceMap } from "effect";
import type { Effect } from "effect";

export interface CuaDriverCallResult {
  readonly content: ReadonlyArray<{
    readonly type: string;
    readonly text?: string | undefined;
    readonly mimeType?: string | undefined;
    readonly data?: string | undefined;
  }>;
  readonly structuredContent?: unknown;
}

export class CuaDriverError extends Data.TaggedError("CuaDriverError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

export interface CuaDriverShape {
  /**
   * Driver tools the selected release profile's policy allows. Absent on drivers that predate
   * release profiles, which serve the legacy (policy v1) tool set.
   */
  readonly allowedTools?: ReadonlySet<string>;
  readonly callTool: (
    name: string,
    args: Record<string, unknown>,
  ) => Effect.Effect<CuaDriverCallResult, CuaDriverError>;
  readonly runDoctor: () => Effect.Effect<string, CuaDriverError>;
  readonly resetProxy: Effect.Effect<void, never>;
  readonly resetAfterUncertainAction: (reason: string) => Effect.Effect<void, CuaDriverError>;
  /**
   * User Stop: rejects queued calls, settles the call in flight, kills the proxy and restarts a
   * socket daemon. Concurrent calls share one restart. `idle`: no socket and no live proxy, so
   * no driver was running. Absent on drivers that predate it.
   */
  readonly stopAllActivity?: (reason: string) => Effect.Effect<"reset" | "idle", CuaDriverError>;
  /**
   * Operation epoch, bumped whenever a daemon generation retires or is replaced. Thread targets
   * and observations from an older epoch are never reused. Absent on drivers without recovery.
   */
  readonly generation?: () => number;
  readonly withExclusiveAccess: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  readonly dispose: Effect.Effect<void, never>;
}

export class CuaDriver extends ServiceMap.Service<CuaDriver, CuaDriverShape>()(
  "t3/computer-use/Services/CuaDriver",
) {}
