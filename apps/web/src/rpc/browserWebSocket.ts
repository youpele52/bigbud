import type * as Socket from "effect/socket/Socket";

/**
 * Browsers cannot send handshake headers. Effect passes plain subprotocols to the
 * constructor unless headers are requested, so an options object is a caller bug.
 */
export function browserWebSocketProtocols(
  options: Socket.WebSocketConstructorOptions | undefined,
): string | Array<string> | undefined {
  if (options === undefined || typeof options === "string" || Array.isArray(options)) {
    return options;
  }
  throw new TypeError("WebSocket client options are not supported by the browser WebSocket.");
}
