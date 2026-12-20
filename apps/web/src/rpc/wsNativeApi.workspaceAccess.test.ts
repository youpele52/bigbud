import { expect, it, vi } from "vitest";
import { rpcClientMock } from "./wsNativeApi.test.helpers";
import type { WsRpcClient } from "./wsRpcClient.types";

it("only attaches the workspace access client to the local desktop native API", async () => {
  const { createWsNativeApiContext } = await import("./wsNativeApi");
  const workspaceAccess = { get: vi.fn(), answer: vi.fn(), revoke: vi.fn(), subscribe: vi.fn() };
  const rpcClient = {
    ...rpcClientMock,
    dispose: vi.fn(async () => {}),
    orchestration: { ...rpcClientMock.orchestration, workspaceAccess },
  } as WsRpcClient;
  const deliveryCursor = { consumerId: "owner", read: () => 0, write: vi.fn() };
  const remote = createWsNativeApiContext({ rpcClient, deliveryCursor });
  const desktop = createWsNativeApiContext({ rpcClient, deliveryCursor, localDesktop: true });
  expect(remote.api.orchestration.workspaceAccess).toBeUndefined();
  expect(desktop.api.orchestration.workspaceAccess).toBe(workspaceAccess);
  await remote.dispose();
  await desktop.dispose();
});
