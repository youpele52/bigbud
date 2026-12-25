import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";

import { ServerSettings, DEFAULT_SERVER_SETTINGS } from "./settings";
import { ServerSettingsPatch } from "./settings.serverPatch";
import { MOMENTS_MODES } from "./settings.moments";

describe("moments settings", () => {
  it("defaults to on as a shared server preference", () => {
    expect(Schema.decodeSync(ServerSettings)({}).moments).toBe("on");
    expect(DEFAULT_SERVER_SETTINGS.moments).toBe("on");
    expect(Schema.decodeSync(ServerSettingsPatch)({})).toEqual({});
  });

  it.each(MOMENTS_MODES)("accepts %s on storage and patches", (mode) => {
    expect(Schema.decodeSync(ServerSettings)({ moments: mode }).moments).toBe(mode);
    expect(Schema.decodeSync(ServerSettingsPatch)({ moments: mode })).toEqual({ moments: mode });
  });

  it("rejects unknown modes on storage and patches", () => {
    expect(() => Schema.decodeUnknownSync(ServerSettings)({ moments: "loud" })).toThrow();
    expect(() => Schema.decodeUnknownSync(ServerSettingsPatch)({ moments: "loud" })).toThrow();
  });
});
