import { expect, it } from "vitest";
import { macPackageBudget } from "./packageMemory";

const gib = 1024 ** 3;
const info = { total: (64 * gib) / 1024, fileBacked: (24 * gib) / 1024, purgeable: gib / 1024 };

it("uses bounded reclaimable cache only at normal macOS pressure", () => {
  const free = 1.5 * gib;
  expect(macPackageBudget(free, info, "1")).toBe(7.5 * gib);
  expect(macPackageBudget(free, { ...info, total: (8 * gib) / 1024 }, "1")).toBe(2.5 * gib);
  expect(macPackageBudget(free, { ...info, fileBacked: 0 }, "1")).toBe(2.5 * gib);
  expect(macPackageBudget(free, info, "unknown")).toBe(free);
  expect(macPackageBudget(free, { ...info, fileBacked: NaN }, "1")).toBe(free);
  for (const pressure of ["2", "4"]) expect(macPackageBudget(4 * gib, info, pressure)).toBe(0);
});
