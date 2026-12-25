import { Moment } from "../moments/feed";
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

export const MOMENTS_WS_METHODS = {
  subscribe: "server.subscribeMoments",
} as const;

/** The server's resolved home-moments pool: built-in moments minus retired ids, plus the feed. */
export const MomentsPoolEvent = Schema.Struct({ moments: Schema.Array(Moment) });
export type MomentsPoolEvent = typeof MomentsPoolEvent.Type;

/** Emits the current pool first, then each change; an empty pool while the setting is `off`. */
export const WsSubscribeMomentsRpc = Rpc.make(MOMENTS_WS_METHODS.subscribe, {
  payload: Schema.Struct({}),
  success: MomentsPoolEvent,
  stream: true,
});
