import { describe, expect, it } from "vitest";
import { voiceLevelDisplay } from "./voiceLevel";

describe("voiceLevelDisplay", () => {
  it("amplifies quiet speech so the waveform moves visibly", () => {
    expect(voiceLevelDisplay(0.0025)).toBeCloseTo(0.1);
    expect(voiceLevelDisplay(0.04)).toBeCloseTo(0.4);
  });

  it("clamps silence, loud input and invalid readings", () => {
    expect(voiceLevelDisplay(0)).toBe(0);
    expect(voiceLevelDisplay(-1)).toBe(0);
    expect(voiceLevelDisplay(1)).toBe(1);
    expect(voiceLevelDisplay(Number.NaN)).toBe(0);
  });
});
