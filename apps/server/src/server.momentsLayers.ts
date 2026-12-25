/**
 * Home moments layers, grouped so `server.ts` only provides them into the runtime: the resolved
 * pool and the remote feed fetcher that feeds it. Desktop/web and remote backends share
 * `RuntimeDependenciesLive`, so both get the same layers.
 *
 * @module server.momentsLayers
 */
import { Layer } from "effect";

import { MomentsFeedLive } from "./moments/Layers/MomentsFeed.ts";
import { MomentsPoolLive } from "./moments/Layers/MomentsPool.ts";

export const MomentsLayerLive = MomentsFeedLive.pipe(Layer.provideMerge(MomentsPoolLive));
