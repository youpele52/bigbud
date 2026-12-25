/**
 * The connected server's moments pool for mobile web. A self-healing subscription per call; an
 * older server that does not know the method answers with an unknown-tag defect, after which this
 * client never asks again (and the server's resulting close is expected, not a disconnect).
 */
import { MOMENTS_WS_METHODS, type MomentsPoolEvent } from "@bigbud/contracts/server/rpc.moments";

import type { MobileRpcClient } from "./mobileRpc";
import { SelfHealingStream } from "./selfHealingStream";

const unsupportedClients = new WeakSet<object>();

export type MobileMomentsClient = Pick<MobileRpcClient, "runOptionalStream">;

export function subscribeMobileMoments(
  client: MobileMomentsClient,
  listener: (event: MomentsPoolEvent) => void,
): () => void {
  if (unsupportedClients.has(client)) return () => undefined;
  const stream: SelfHealingStream = new SelfHealingStream(({ onExit }) =>
    client.runOptionalStream({
      tag: MOMENTS_WS_METHODS.subscribe,
      open: (protocol) => protocol[MOMENTS_WS_METHODS.subscribe]({}),
      onItem: listener,
      onUnsupported: () => {
        unsupportedClients.add(client);
        stream.stop();
      },
      onExit,
    }),
  );
  stream.start();
  return () => stream.stop();
}
