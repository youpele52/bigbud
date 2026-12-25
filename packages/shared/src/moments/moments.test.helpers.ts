import type { Moment } from "@bigbud/contracts/moments/feed";

/** A valid UTC moment for tests; override any field. */
export function testMoment(id: string, overrides: Partial<Moment> = {}): Moment {
  return {
    id,
    slot: "home",
    window: { from: "2027-01-01T00:00:00Z", to: "2027-01-08T00:00:00Z", timezone: "utc" },
    message: { title: "Hello" },
    ...overrides,
  };
}
