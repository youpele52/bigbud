import { describe, expect, it } from "vitest";

import {
  MOMENT_PARTICLE_BUDGET,
  momentLayerAttributes,
  momentPalette,
  momentParticleVars,
  resolveMomentVisual,
} from "./model";
import { baseMoment, withMoment } from "./moments.test.fixtures";

describe("resolveMomentVisual", () => {
  it("resolves known presets with deterministic particles within the budget", () => {
    const first = resolveMomentVisual(baseMoment);
    const second = resolveMomentVisual(baseMoment);
    expect(first.effect?.preset).toBe("confetti-burst");
    expect(first.ornament).toBe("party-hat");
    expect(first).toEqual(second);
    for (const preset of ["snow", "confetti-burst", "sparkle", "glow", "shimmer"]) {
      for (const intensity of ["low", "medium"] as const) {
        const visual = resolveMomentVisual(withMoment({ effect: { preset, intensity } }));
        expect(visual.effect?.particles.length).toBeLessThanOrEqual(MOMENT_PARTICLE_BUDGET);
      }
    }
    expect(
      resolveMomentVisual(withMoment({ effect: { preset: "glow", intensity: "low" } })).effect,
    ).toMatchObject({ preset: "glow", particles: [] });
  });

  it("degrades unknown presets to message only", () => {
    const visual = resolveMomentVisual(
      withMoment({
        effect: { preset: "fireworks-2030", intensity: "medium" },
        ornament: { preset: "crown", anchor: "logo" },
      }),
    );
    expect(visual).toEqual({});
    expect(
      resolveMomentVisual(withMoment({ effect: { preset: "fireworks-2030", intensity: "low" } })),
    ).toEqual({ ornament: "party-hat" });
  });

  it("keeps only #rrggbb palette colors, at most four", () => {
    expect(
      momentPalette("snow", [
        "#fff",
        "red",
        "url(x)",
        "#12345678",
        "#AaBbCc",
        "#aaaaaa",
        "#bbbbbb",
        "#cccccc",
        "#dddddd",
      ]),
    ).toEqual(["#AaBbCc", "#aaaaaa", "#bbbbbb", "#cccccc"]);
    expect(momentPalette("glow", ["#ffff", "#fff"])).toEqual(["#a78bfa"]);
    expect(momentPalette("glow", ["javascript:alert(1)"])).toEqual(["#a78bfa"]);
  });

  it("emits particle variables and omits false layer states", () => {
    const particle = resolveMomentVisual(baseMoment).effect!.particles[0]!;
    expect(momentParticleVars(particle)["--moment-x"]).toBe("50%");
    expect(momentLayerAttributes({ still: true, paused: false, faded: true })).toEqual({
      "data-moment-still": "true",
      "data-moment-faded": "true",
    });
  });
});
