import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import { ServerSettings } from "./settings";
import { ServerSettingsPatch } from "./settings.serverPatch";

describe("workspace fallback thread setting", () => {
  it("defaults on, including for settings saved before it existed", () => {
    const settings = Schema.decodeUnknownSync(ServerSettings)({ enableAssistantStreaming: true });
    expect(settings.workspaceFallbackThreads).toBe(true);
  });

  it("can be turned off with a server patch", () => {
    expect(
      Schema.decodeUnknownSync(ServerSettingsPatch)({ workspaceFallbackThreads: false }),
    ).toEqual({ workspaceFallbackThreads: false });
  });
});
