import { WS_METHODS, WsRpcGroup } from "@bigbud/contracts";
import { MobileWsRpcGroup } from "@bigbud/contracts/server/rpc.mobile";
import { describe, expect, it } from "vitest";

describe("editable keybindings RPC surface", () => {
  it("is available to full WebSocket clients but not the mobile RPC group", () => {
    for (const method of [
      WS_METHODS.serverGetEditableKeybindings,
      WS_METHODS.serverEditKeybindings,
    ]) {
      expect(WsRpcGroup.requests.has(method)).toBe(true);
      expect(MobileWsRpcGroup.requests.has(method)).toBe(false);
    }
  });
});
