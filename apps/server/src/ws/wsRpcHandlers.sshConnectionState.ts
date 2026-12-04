import { SSH_CONNECTION_STATE_WS_METHODS } from "@bigbud/contracts/server/server.sshConnectionState";
import type { SshConnectionStateEvent } from "@bigbud/contracts/server/server.sshConnectionState";
import { Effect, Queue, Stream } from "effect";

import { observeRpcStream } from "../observability/RpcInstrumentation.ts";
import { sshConnectionSnapshot, subscribeSshConnectionStates } from "../ssh/sshConnectionStates.ts";

/** A subscriber this far behind is ended; its resubscription replays the snapshot. */
const MAX_BACKLOG = 1_024;

/**
 * One status per SSH host: the current state of every known target, then each change.
 * Publishing never waits for a reader; a stalled reader is ended instead of growing.
 */
export const makeWsRpcSshConnectionStateHandlers = () => ({
  [SSH_CONNECTION_STATE_WS_METHODS.subscribe]: (_input: unknown) =>
    observeRpcStream(
      SSH_CONNECTION_STATE_WS_METHODS.subscribe,
      Stream.callback<SshConnectionStateEvent>((queue) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            const offer = (event: SshConnectionStateEvent) => {
              if (Queue.sizeUnsafe(queue) >= MAX_BACKLOG) Queue.endUnsafe(queue);
              else Queue.offerUnsafe(queue, event);
            };
            for (const event of sshConnectionSnapshot()) offer(event);
            return subscribeSshConnectionStates(offer);
          }),
          (unsubscribe) => Effect.sync(unsubscribe),
        ),
      ),
      { "rpc.aggregate": "ssh" },
    ),
});
