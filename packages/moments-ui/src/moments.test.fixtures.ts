import type { Moment } from "@bigbud/contracts/moments/feed";

export const baseMoment: Moment = {
  id: "new-year-2027",
  slot: "home",
  window: { from: "2026-12-31T00:00:00", to: "2027-01-02T23:59:59", timezone: "local" },
  message: { title: "Happy New Year!", body: "Here's to 2027." },
  effect: { preset: "confetti-burst", intensity: "low" },
  ornament: { preset: "party-hat", anchor: "logo" },
};

export const withMoment = (patch: Partial<Moment>): Moment => ({ ...baseMoment, ...patch });
