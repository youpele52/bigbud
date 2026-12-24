import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";

import { TerminalInteractionSettingsFields } from "./settings.terminal";

const decode = Schema.decodeUnknownSync(Schema.Struct(TerminalInteractionSettingsFields));

describe("predictive typing setting", () => {
  it("is on for new and previously saved settings", () => {
    expect(decode({}).terminalPredictiveTyping).toBe(true);
    expect(decode({ terminalInlineImages: false }).terminalPredictiveTyping).toBe(true);
  });

  it("can be switched off", () => {
    expect(decode({ terminalPredictiveTyping: false }).terminalPredictiveTyping).toBe(false);
  });
});
