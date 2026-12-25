import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";

import { MomentCtaAction, MomentsFeed } from "./feed";

const decodeAction = Schema.decodeUnknownSync(MomentCtaAction);
const decodeFeed = Schema.decodeUnknownSync(MomentsFeed);

const moment = {
  id: "hello",
  slot: "home",
  window: { from: "2027-01-01T00:00:00Z", timezone: "utc" },
  message: { title: "Hello" },
};

describe("moments feed schema", () => {
  it("decodes known CTA actions and keeps unknown ones as a bare type", () => {
    expect(decodeAction({ type: "url", href: "https://bigbud.app" })).toEqual({
      type: "url",
      href: "https://bigbud.app",
    });
    expect(decodeAction({ type: "openPanel", panel: "x" })).toEqual({ type: "openPanel" });
  });

  it("rejects a known action missing its field, like the Rust model", () => {
    expect(() => decodeAction({ type: "url" })).toThrow();
    expect(() => decodeAction({ type: "settings" })).toThrow();
  });

  it("strips unknown keys and accepts unknown presets", () => {
    const feed = decodeFeed({
      schemaVersion: 1,
      generatedAt: "2027-01-01T00:00:00Z",
      signature: "later",
      moments: [{ ...moment, extra: 1, effect: { preset: "aurora", intensity: "low" } }],
      retiredIds: [],
    });
    expect(feed).not.toHaveProperty("signature");
    expect(feed.moments[0]).not.toHaveProperty("extra");
    expect(feed.moments[0]?.effect?.preset).toBe("aurora");
  });

  it("rejects explicit nulls for optional keys and unknown enum values", () => {
    const base = { schemaVersion: 1, generatedAt: "2027-01-01T00:00:00Z", retiredIds: [] };
    expect(() => decodeFeed({ ...base, moments: [{ ...moment, cta: null }] })).toThrow();
    expect(() => decodeFeed({ ...base, moments: [{ ...moment, slot: "composer" }] })).toThrow();
    expect(() => decodeFeed({ ...base, moments: [{ ...moment, weight: 1.5 }] })).toThrow();
    expect(() => decodeFeed({ ...base, moments: [], retiredIds: undefined })).toThrow();
  });
});
