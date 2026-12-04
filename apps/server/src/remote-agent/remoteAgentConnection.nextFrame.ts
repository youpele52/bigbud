import type { RemoteAgentFrame } from "./remoteAgentProtocol.ts";
import type { FrameWaiter } from "./remoteAgentConnection.request.ts";
import { RemoteAgentFrameInbox } from "./remoteAgentConnection.inbox.ts";

export interface NextRemoteFrameInput {
  readonly inbox: RemoteAgentFrameInbox;
  readonly failure: Error | null;
  readonly closedError?: Error;
  readonly cancelledError: Error;
  readonly matches?: (frame: RemoteAgentFrame) => boolean;
  readonly signal?: AbortSignal;
}

export function nextRemoteAgentFrame(input: NextRemoteFrameInput): Promise<RemoteAgentFrame> {
  const { inbox, matches, signal } = input;
  const queued = matches ? inbox.takeUnclaimed(matches) : inbox.takeUnwaited();
  if (queued) return Promise.resolve(queued);
  if (input.failure) return Promise.reject(input.failure);
  if (input.closedError) return Promise.reject(input.closedError);
  if (signal?.aborted) return Promise.reject(input.cancelledError);

  return new Promise<RemoteAgentFrame>((resolve, reject) => {
    let waiter: FrameWaiter;
    const cleanup = () => {
      signal?.removeEventListener("abort", abort);
      const index = inbox.waiters.indexOf(waiter);
      if (index >= 0) inbox.waiters.splice(index, 1);
    };
    const abort = () => {
      cleanup();
      reject(input.cancelledError);
    };
    waiter = {
      ...(matches ? { matches } : {}),
      resolve: (frame) => {
        cleanup();
        resolve(frame);
      },
      reject: (error) => {
        cleanup();
        reject(error);
      },
    };
    inbox.waiters.push(waiter);
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort, { once: true });
  });
}
