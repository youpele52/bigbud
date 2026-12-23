import { expect, it, vi } from "vitest";
import { rpcClientMock } from "./wsNativeApi.test.helpers";
import { createServerRemoteRpcMethods } from "./wsRpcClient.serverRemote";
import type { WsTransport } from "./wsTransport";

it("uses only the dedicated setup RPC even on an older server", async () => {
  const input = { executionTargetId: "ssh:host=dev&transport=direct-ssh" };
  const setup = vi.fn().mockRejectedValue(new Error("unknown method"));
  const install = vi.fn();
  const client = { "server.setupTerminalHelper": setup, "server.installRemoteAgent": install };
  const transport = {
    request: (run: (rpc: typeof client) => unknown) => run(client),
  } as unknown as WsTransport;
  rpcClientMock.server.setupTerminalHelper.mockImplementation(
    createServerRemoteRpcMethods(transport).setupTerminalHelper,
  );
  const { createWsNativeApi } = await import("./wsNativeApi");
  await expect(createWsNativeApi().server.setupTerminalHelper(input)).rejects.toThrow(
    "unknown method",
  );
  expect(setup).toHaveBeenCalledWith(input);
  expect(install).not.toHaveBeenCalled();
  expect(rpcClientMock.server.installRemoteAgent).not.toHaveBeenCalled();
});
