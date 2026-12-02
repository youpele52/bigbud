import { describe, expect, it } from "vitest";

import { isLocalLoopbackWebMode } from "./browserUpload.logic";

describe("isLocalLoopbackWebMode", () => {
  it.each(["localhost", "127.0.0.1", "::1", "[::1]"])("allows loopback host %s", (hostname) => {
    expect(isLocalLoopbackWebMode({ hostname, hasDesktopBridge: false })).toBe(true);
  });

  it.each(["bigbud.app", "192.168.1.20", "remote.example"])(
    "rejects non-loopback host %s",
    (hostname) => {
      expect(isLocalLoopbackWebMode({ hostname, hasDesktopBridge: false })).toBe(false);
    },
  );

  it("uses local WebSocket upload only for a local non-mobile WebSocket", () => {
    expect(
      isLocalLoopbackWebMode({
        hostname: "localhost",
        websocketUrl: "ws://127.0.0.1:3020/ws?token=local",
        hasDesktopBridge: false,
      }),
    ).toBe(true);
    expect(
      isLocalLoopbackWebMode({
        hostname: "localhost",
        websocketUrl: "wss://remote.example/ws?token=remote",
        hasDesktopBridge: false,
      }),
    ).toBe(false);
    expect(
      isLocalLoopbackWebMode({
        hostname: "localhost",
        websocketUrl: "wss://gateway.ts.net/mobile-ws?token=mobile",
        hasDesktopBridge: false,
      }),
    ).toBe(false);
  });

  it("leaves native desktop and mobile clients outside local WebSocket upload mode", () => {
    expect(isLocalLoopbackWebMode({ hostname: "localhost", hasDesktopBridge: true })).toBe(false);
    expect(
      isLocalLoopbackWebMode({
        hostname: "localhost",
        hasDesktopBridge: false,
        hasNativeApi: true,
      }),
    ).toBe(false);
  });
});
