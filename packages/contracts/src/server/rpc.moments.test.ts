import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";

import { WsRpcGroup } from "./rpc";
import { MobileWsRpcGroup } from "./rpc.mobile";
import { MOMENTS_WS_METHODS, MomentsPoolEvent } from "./rpc.moments";

describe("moments RPC", () => {
  it("is admitted by the desktop and mobile groups", () => {
    expect(WsRpcGroup.requests.has(MOMENTS_WS_METHODS.subscribe)).toBe(true);
    expect(MobileWsRpcGroup.requests.has(MOMENTS_WS_METHODS.subscribe)).toBe(true);
  });

  it("decodes a pool event and keeps unknown presets for clients to degrade", () => {
    const event = Schema.decodeUnknownSync(MomentsPoolEvent)({
      moments: [
        {
          id: "a",
          slot: "home",
          window: { from: "2027-01-01T00:00:00Z", timezone: "utc" },
          message: { title: "A" },
          effect: { preset: "future-preset", intensity: "low" },
        },
      ],
    });
    expect(event.moments[0]?.effect?.preset).toBe("future-preset");
  });
});
