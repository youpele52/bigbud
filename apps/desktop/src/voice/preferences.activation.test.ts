import { describe, expect, it } from "vitest";
import { defaultReadback } from "./preferences.readback";
import {
  activatedPreferences,
  configuredPreferences,
  readbackAfterActivation,
} from "./preferences.activation";
import { defaults } from "./preferences";

const legacyPreferences = { ...defaults, enabled: false };

describe("voice activation", () => {
  it("enables dictation and acknowledges spoken replies after explicit activation", () => {
    const next = activatedPreferences(legacyPreferences, {});
    const readback = readbackAfterActivation(defaultReadback, legacyPreferences.enabled);

    expect(next.enabled).toBe(true);
    expect(next.dictationEnabled).toBe(true);
    expect(readback.enabled).toBe(true);
    expect(readback.acknowledged).toBe(true);
  });

  it("preserves paused state when activation does not explicitly resume", () => {
    const current = { ...defaults, enabled: false, paused: true };

    expect(activatedPreferences(current, {}).paused).toBe(true);
  });

  it("preserves independently configured readback when already enabled", () => {
    const current = { ...defaultReadback, enabled: false, acknowledged: false };

    expect(readbackAfterActivation(current, true)).toBe(current);
  });

  it("does not enable dictation from a legacy configure patch", () => {
    const current = { ...defaults, enabled: false, dictationEnabled: false };
    const configured = configuredPreferences(current, { enabled: true });

    expect(configured.dictationEnabled).toBe(false);
  });
});
