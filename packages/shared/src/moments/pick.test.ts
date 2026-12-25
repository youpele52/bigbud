import { describe, expect, it } from "vitest";

import { pickMoment } from "./pick";
import { testMoment } from "./moments.test.helpers";

const heavy = testMoment("heavy", { weight: 3 });
const light = testMoment("light");

describe("pickMoment", () => {
  it("picks by weight from the injected random source", () => {
    expect(pickMoment([heavy, light], { random: () => 0 })?.id).toBe("heavy");
    expect(pickMoment([heavy, light], { random: () => 0.74 })?.id).toBe("heavy");
    expect(pickMoment([heavy, light], { random: () => 0.75 })?.id).toBe("light");
    expect(pickMoment([heavy, light], { random: () => 0.999 })?.id).toBe("light");
  });

  it("follows the weights over a seeded sequence", () => {
    let seed = 42;
    const random = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    let heavyCount = 0;
    for (let index = 0; index < 4000; index += 1) {
      if (pickMoment([heavy, light], { random })?.id === "heavy") heavyCount += 1;
    }
    expect(heavyCount / 4000).toBeGreaterThan(0.7);
    expect(heavyCount / 4000).toBeLessThan(0.8);
  });

  it("never repeats the last-shown moment when another is eligible", () => {
    for (const value of [0, 0.5, 0.99]) {
      expect(pickMoment([heavy, light], { random: () => value, lastShownId: "heavy" })?.id).toBe(
        "light",
      );
    }
  });

  it("shows a single eligible moment even when it was shown last", () => {
    expect(pickMoment([light], { random: () => 0.5, lastShownId: "light" })?.id).toBe("light");
  });

  it("returns nothing for an empty pool and tolerates out-of-range random values", () => {
    expect(pickMoment([], { random: () => 0.5 })).toBeUndefined();
    expect(pickMoment([heavy, light], { random: () => 1 })?.id).toBe("light");
    expect(pickMoment([heavy, light], { random: () => -1 })?.id).toBe("heavy");
  });
});
