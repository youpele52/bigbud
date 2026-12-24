import * as Schema from "effect/Schema";
import { expect, it } from "vitest";
import { WS_METHODS } from "../constants/websocket.constant";
import { WsRpcGroup } from "./rpc";
import { MobileWsRpcGroup } from "./rpc.mobile";
import { TerminalHelperSetupAuthority } from "./rpc.remoteAgent";
import {
  ServerSetupTerminalHelperInput,
  ServerSetupTerminalHelperResult,
} from "./server.remoteAgentInstall";

it("exposes setup only on the guarded non-mobile RPC group", () => {
  const method = WS_METHODS.serverSetupTerminalHelper;
  expect(WsRpcGroup.requests.get(method)?.middlewares).toContain(TerminalHelperSetupAuthority);
  expect([...MobileWsRpcGroup.requests.keys()]).not.toContain(method);
});

it("preserves exact Direct SSH identity and only accepts positive readiness", () => {
  const input = { executionTargetId: "ssh:user=test&host=dev&port=2222&transport=direct-ssh" };
  const decode = Schema.decodeUnknownSync(ServerSetupTerminalHelperInput);
  expect(decode(input)).toEqual(input);
  expect(() => decode({ executionTargetId: "ssh:host=dev&transport=agent" })).toThrow();
  expect(Schema.is(ServerSetupTerminalHelperResult)({ ready: false })).toBe(false);
  expect(Schema.is(ServerSetupTerminalHelperResult)({ ready: true })).toBe(true);
});
