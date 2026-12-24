import { WS_METHODS } from "@bigbud/contracts";
import { expect, it } from "vitest";
import { createWsRpcClient } from "./wsRpcClient";
import type { WsTransport } from "./wsTransport";
import {
  type MockWebSocket,
  createTransport,
  getSocket,
  registerTestHooks,
  waitFor,
} from "./wsTransport.test.helpers";

const sockets: MockWebSocket[] = [];
const transports: WsTransport[] = [];
registerTestHooks(sockets, transports);

const input = { threadId: "thread", terminalId: "pane", line: "git sta", requestId: "r-1" };

function frames(socket: MockWebSocket) {
  return socket.sent.map(
    (frame) => JSON.parse(frame) as { _tag: string; tag?: string; id?: string },
  );
}

it("interrupts a dispatched AI suggestion over WebSocket on abort", async () => {
  const client = createWsRpcClient(createTransport(transports, "ws://localhost:3020"));
  await waitFor(() => expect(sockets).toHaveLength(1));
  const socket = getSocket(sockets);
  socket.open();
  const controller = new AbortController();
  const pending = client.terminal.commandSuggestionAi(input, { signal: controller.signal });
  const rejected = expect(pending).rejects.toThrow();
  await waitFor(() =>
    expect(frames(socket)).toContainEqual(
      expect.objectContaining({
        _tag: "Request",
        tag: WS_METHODS.terminalCommandSuggestionAi,
        payload: input,
      }),
    ),
  );
  const requestId = frames(socket).find(
    (frame) => frame.tag === WS_METHODS.terminalCommandSuggestionAi,
  )!.id;
  controller.abort();
  await rejected;
  await waitFor(() => expect(frames(socket)).toContainEqual({ _tag: "Interrupt", requestId }));
});

it("never dispatches an AI suggestion whose signal is already aborted", async () => {
  const client = createWsRpcClient(createTransport(transports, "ws://localhost:3020"));
  await waitFor(() => expect(sockets).toHaveLength(1));
  const socket = getSocket(sockets);
  socket.open();
  const controller = new AbortController();
  controller.abort();
  await expect(
    client.terminal.commandSuggestionAi(input, { signal: controller.signal }),
  ).rejects.toThrow();
  expect(frames(socket).some((frame) => frame.tag === WS_METHODS.terminalCommandSuggestionAi)).toBe(
    false,
  );
});
