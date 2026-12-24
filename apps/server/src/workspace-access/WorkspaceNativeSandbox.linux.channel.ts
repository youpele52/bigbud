import { connect, createServer, type Socket } from "node:net";

/** Matches the launcher's in-namespace forwarder: bounded, never queued. */
const MAX_CONNECTIONS = 32;

export interface ModelChannel {
  readonly close: () => Promise<void>;
}

/**
 * The host side of the Linux sandbox's single model channel. The launcher's
 * forwarder accepts on `127.0.0.1:<port>` inside the network namespace and connects
 * to this Unix socket, which relays to the trusted loopback endpoint on the same port
 * on the host. The socket lives in the launcher's private state folder, never in the
 * sandbox's own `/state`.
 */
export async function openModelChannel(path: string, port: number): Promise<ModelChannel> {
  const open = new Set<Socket>();
  let connections = 0;
  const server = createServer({ allowHalfOpen: true }, (inside) => {
    if (connections >= MAX_CONNECTIONS) {
      inside.destroy();
      return;
    }
    connections++;
    inside.once("close", () => connections--);
    const outside = connect({ host: "127.0.0.1", port, allowHalfOpen: true });
    const pair = [inside, outside];
    for (const socket of pair) {
      open.add(socket);
      socket.once("close", () => open.delete(socket));
      // A broken relay ends only this connection, in both directions.
      socket.once("error", () => pair.forEach((each) => each.destroy()));
    }
    inside.pipe(outside);
    outside.pipe(inside);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, () => {
      server.off("error", reject);
      resolve();
    });
  });
  let closing: Promise<void> | undefined;
  return {
    close: () =>
      (closing ??= new Promise<void>((resolve) => {
        server.close(() => resolve());
        for (const socket of open) socket.destroy();
      })),
  };
}
