import * as Effect from "effect/Effect";
import { expect, it } from "vitest";
import { REMOTE_BACKEND_WINDOWS_CLIENT_UNAVAILABLE_MESSAGE } from "@bigbud/contracts/constants/remoteBackend.constant.ts";
import { WS_METHODS } from "@bigbud/contracts/constants/websocket.constant.ts";
import type { RemoteBackendRelayError } from "@bigbud/contracts/server/remoteBackendRelay.ts";
import type { RemoteBackendRelayLeases } from "../remote-backend/clientRelay.leases.ts";
import { sshMonitorCallerId } from "../ssh/sshMonitor.connections.ts";
import { makeWsRpcRemoteBackendRelayHandlers } from "./wsRpcHandlers.remoteBackendRelay.ts";

const instanceId = "relay-platform";
const profileId = "rb-0123456789abcdef0123456789abcdef";
const requestId = "11111111-2222-4333-8444-555555555555";

function handlersFor(platform: NodeJS.Platform) {
  const calls: string[] = [];
  const leases = {
    list: async () => {
      calls.push("list");
      return { availability: "available", profiles: [] };
    },
    open: async () => {
      calls.push("open");
      return { leaseId: requestId };
    },
    close: async () => {
      calls.push("close");
      return { closed: true };
    },
    cancel: async () => {
      calls.push("cancel");
      return { closed: true };
    },
  } as unknown as RemoteBackendRelayLeases;
  const handlers = makeWsRpcRemoteBackendRelayHandlers({
    leases,
    instanceId,
    local: true,
    platform,
  });
  const options = { client: { id: 1 } };
  const all = [
    handlers[WS_METHODS.serverListRemoteBackendRelayProfiles](undefined, options),
    handlers[WS_METHODS.serverOpenRemoteBackendRelay]({ profileId, requestId }, options),
    handlers[WS_METHODS.serverCloseRemoteBackendRelay]({ leaseId: requestId }, options),
  ];
  return { calls, all };
}

it("a Windows client never lists, opens or closes a remote backend relay (decision 2026-11-27)", async () => {
  expect(sshMonitorCallerId(instanceId, 1)).toBeTruthy();
  const { calls, all } = handlersFor("win32");
  for (const effect of all)
    await expect(
      Effect.runPromise(effect as Effect.Effect<unknown, RemoteBackendRelayError>),
    ).rejects.toMatchObject({
      code: "unavailable",
      message: REMOTE_BACKEND_WINDOWS_CLIENT_UNAVAILABLE_MESSAGE,
    });
  expect(calls).toEqual([]);
});

it("Linux and macOS clients still reach the relay leases", async () => {
  for (const platform of ["linux", "darwin"] as const) {
    const { calls, all } = handlersFor(platform);
    for (const effect of all)
      await Effect.runPromise(effect as Effect.Effect<unknown, RemoteBackendRelayError>);
    expect(calls).toEqual(["list", "open", "close"]);
  }
});
