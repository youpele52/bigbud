import { it, expect } from "vitest";
import { resolveCivilTarget } from "./policy.ts";

it("corrects future wall-clock targets across both daylight saving transitions", () => {
  const spring = Date.parse("2026-03-08T07:00:00Z") / 1000;
  const fall = Date.parse("2026-11-01T06:00:00Z") / 1000;
  const offset = (seconds: number) => (seconds < spring || seconds >= fall ? 300 : 240);
  expect(resolveCivilTarget(spring + 1800, 300, offset)).toBe(spring);
  expect(resolveCivilTarget(spring + 7200, 300, offset)).toBe(spring + 3600);
  expect(resolveCivilTarget(fall, 240, offset)).toBe(fall + 3600);
  expect(resolveCivilTarget(fall - 1800, 240, offset)).toBe(fall - 1800);
});
