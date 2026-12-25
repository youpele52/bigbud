import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { describe, expect, it, vi } from "vitest";

import { MobileRpcClient } from "./mobileRpc";
import { subscribeMobileMoments } from "./mobileRpc.moments";

function makeClient(protocol: Record<string, unknown>) {
  return new MobileRpcClient("ws://fixture", undefined, {
    clientPromise: Promise.resolve(protocol as never),
    runtime: {
      runCallback: Effect.runCallback,
      runSync: () => ({}),
      runPromise: async () => undefined,
      dispose: () => undefined,
    } as never,
  });
}

describe("mobile moments subscription", () => {
  it("delivers the server's pool events", async () => {
    const subscribe = vi.fn(() => Stream.make({ moments: [] }).pipe(Stream.concat(Stream.never)));
    const client = makeClient({ "server.subscribeMoments": subscribe });
    const listener = vi.fn();
    const stop = subscribeMobileMoments(client, listener);
    await vi.waitFor(() => expect(listener).toHaveBeenCalledWith({ moments: [] }));
    stop();
    expect(subscribe).toHaveBeenCalledOnce();
  });

  it("stops asking an older server that does not know the method", async () => {
    const subscribe = vi.fn(() => Stream.die("Unknown request tag: server.subscribeMoments"));
    const client = makeClient({ "server.subscribeMoments": subscribe });
    subscribeMobileMoments(client, vi.fn());
    await vi.waitFor(() => expect(subscribe).toHaveBeenCalledOnce());
    // The self-healing stream would restart within a microtask; unsupported stops it instead.
    await new Promise((resolve) => setTimeout(resolve, 20));
    subscribeMobileMoments(client, vi.fn());
    expect(subscribe).toHaveBeenCalledOnce();
  });
});
