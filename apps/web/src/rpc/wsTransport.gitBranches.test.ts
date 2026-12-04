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

it("interrupts branch listing over WebSocket on abort", async () => {
  const client = createWsRpcClient(createTransport(transports, "ws://localhost:3020"));
  await waitFor(() => expect(sockets).toHaveLength(1));
  const socket = getSocket(sockets);
  socket.open();
  const controller = new AbortController();
  const pending = client.git.listBranches(
    { cwd: "/repo", executionTargetId: "ssh:test", limit: 1 },
    { signal: controller.signal },
  );
  const rejected = expect(pending).rejects.toThrow();
  const frames = () =>
    socket.sent.map((frame) => JSON.parse(frame) as { _tag: string; tag?: string; id?: string });
  await waitFor(() =>
    expect(frames()).toContainEqual(
      expect.objectContaining({
        _tag: "Request",
        tag: WS_METHODS.gitListBranches,
        payload: { cwd: "/repo", executionTargetId: "ssh:test", limit: 1 },
      }),
    ),
  );
  const requestId = frames().find((frame) => frame.tag === WS_METHODS.gitListBranches)!.id;
  controller.abort();
  await rejected;
  await waitFor(() => expect(frames()).toContainEqual({ _tag: "Interrupt", requestId }));
});
