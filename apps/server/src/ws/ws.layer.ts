import type * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import type * as Rpc from "effect/rpc/Rpc";
import type * as RpcGroup from "effect/rpc/RpcGroup";
import type { Scope } from "effect/Scope";
import type * as Stream from "effect/Stream";

/** What one handler needs from its environment; the RPC server supplies its `Scope`. */
type HandlerRequirements<Handler> = Handler extends (
  ...args: never
) =>
  | Effect.Effect<infer _A, infer _E, infer R>
  | Stream.Stream<infer _A, infer _E, infer R>
  | Rpc.Wrapper<Effect.Effect<infer _A, infer _E, infer R>>
  | Rpc.Wrapper<Stream.Stream<infer _A, infer _E, infer R>>
  ? Exclude<R, Scope>
  : never;

/** What the group's middleware still needs. */
type MiddlewareRequirements<R extends Rpc.Any> =
  R extends Rpc.Rpc<infer _T, infer _P, infer _S, infer _E, infer _M, infer Requires>
    ? Requires
    : never;

/**
 * `group.toLayer(build)` for a group too large for Effect's own signature. That one finds each
 * handler's services by testing it against every RPC in the group, so its cost grows with the
 * square of the group: the desktop group used 4.7 of the 5 million type instantiations TypeScript
 * allows, and failed (TS2589) depending on which file was checked first. This reads each handler
 * once. Handlers are still checked against the group. A service that RPC middleware provides stays
 * listed as a requirement, which can only cause a compile error, never hide a missing service.
 */
export const largeRpcGroupLayer = <
  R extends Rpc.Any,
  Handlers extends RpcGroup.HandlersFrom<R>,
  E,
  RX,
>(
  group: RpcGroup.RpcGroup<R>,
  build: Effect.Effect<Handlers, E, RX>,
): Layer.Layer<
  Rpc.ToHandler<R>,
  E,
  | Exclude<RX, Scope>
  | MiddlewareRequirements<R>
  | { [K in keyof Handlers]: HandlerRequirements<Handlers[K]> }[keyof Handlers]
> =>
  (group as unknown as RpcGroup.RpcGroup<any>).toLayer(
    build as Effect.Effect<any, E, any>,
  ) as never;
