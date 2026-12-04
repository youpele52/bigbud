import type * as Net from "node:net";

/**
 * JSON lines over the owner's private relay socket. Requests are answered in order, one reply
 * each; lines carrying `event` are unsolicited and go to `onEvent`. Every request has a
 * deadline, lines are bounded, and any protocol error closes the channel.
 *
 * @module sshOwnerProductionTerminalHooks.channel
 */

export const RELAY_MAX_LINE_BYTES = 256 * 1024;
export const RELAY_REQUEST_TIMEOUT_MS = 10_000;

type Json = Record<string, unknown>;

export interface RelayLineChannel {
  readonly request: (message: Json) => Promise<Json>;
  readonly close: () => void;
}

interface Pending {
  readonly resolve: (value: Json) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

export function makeRelayLineChannel(
  socket: Net.Socket,
  handlers: { readonly onEvent: (event: Json) => void; readonly onClose: () => void },
  timeoutMs = RELAY_REQUEST_TIMEOUT_MS,
): RelayLineChannel {
  const pending: Pending[] = [];
  let buffered = Buffer.alloc(0);
  let closed = false;

  const close = () => {
    if (closed) return;
    closed = true;
    socket.destroy();
    for (const entry of pending.splice(0)) {
      clearTimeout(entry.timer);
      entry.reject(new Error("The terminal hook relay closed."));
    }
    handlers.onClose();
  };

  const line = (bytes: Buffer) => {
    let value: unknown;
    try {
      value = JSON.parse(bytes.toString("utf8"));
    } catch {
      return close();
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) return close();
    const message = value as Json;
    if ("event" in message) return handlers.onEvent(message);
    const next = pending.shift();
    if (!next) return close();
    clearTimeout(next.timer);
    next.resolve(message);
  };

  socket.on("data", (chunk: Buffer) => {
    buffered = Buffer.concat([buffered, chunk]);
    for (let newline = buffered.indexOf(0x0a); newline >= 0; newline = buffered.indexOf(0x0a)) {
      const current = buffered.subarray(0, newline);
      buffered = buffered.subarray(newline + 1);
      line(current);
      // A protocol error closed the channel: drop the rest.
      if (closed) return;
    }
    if (buffered.length > RELAY_MAX_LINE_BYTES) close();
  });
  socket.on("error", close);
  socket.on("close", close);

  return {
    request: (message) =>
      new Promise<Json>((resolve, reject) => {
        if (closed) return reject(new Error("The terminal hook relay closed."));
        const timer = setTimeout(close, timeoutMs);
        pending.push({ resolve, reject, timer });
        socket.write(`${JSON.stringify(message)}\n`);
      }),
    close,
  };
}
