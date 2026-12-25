import { describe, expect, it } from "vitest";

import { testMoment } from "./moments.test.helpers";
import {
  isMomentsFeedStampAhead,
  MOMENTS_LIMITS,
  validateMomentsFeedText,
  validateMomentsFeedValue,
} from "./validate";

const feed = (overrides: Record<string, unknown> = {}) => ({
  schemaVersion: 1,
  generatedAt: "2027-01-01T00:00:00Z",
  moments: [testMoment("hello")],
  retiredIds: [],
  ...overrides,
});

const failureOf = (value: unknown) => {
  const result = validateMomentsFeedValue(value);
  return result.ok ? "ok" : result.failure;
};

describe("validateMomentsFeed", () => {
  it("accepts a good feed and ignores unknown top-level fields", () => {
    const result = validateMomentsFeedText(JSON.stringify(feed({ signature: "later" })));
    expect(result.ok).toBe(true);
    expect(result.ok && result.feed).not.toHaveProperty("signature");
  });

  it("rejects oversized bodies before parsing", () => {
    const raw = " ".repeat(MOMENTS_LIMITS.maxFeedBytes + 1);
    expect(validateMomentsFeedText(raw)).toMatchObject({ ok: false, failure: "tooLarge" });
    const bytes = new TextEncoder().encode(JSON.stringify(feed()));
    expect(validateMomentsFeedText(bytes).ok).toBe(true);
  });

  it("rejects bad JSON and unknown schema versions", () => {
    expect(validateMomentsFeedText("{")).toMatchObject({ ok: false, failure: "json" });
    expect(failureOf(feed({ schemaVersion: 2 }))).toBe("schemaVersion");
    expect(failureOf([])).toBe("schemaVersion");
  });

  it("rejects too many moments or retired ids", () => {
    const moments = Array.from({ length: 51 }, (_, index) => testMoment(`m-${index}`));
    expect(failureOf(feed({ moments }))).toBe("invalid");
    expect(failureOf(feed({ moments: moments.slice(0, 50) }))).toBe("ok");
    const retiredIds = Array.from({ length: 201 }, (_, index) => `old-${index}`);
    expect(failureOf(feed({ retiredIds }))).toBe("invalid");
  });

  it("rejects bad link hosts and overlapping retired ids", () => {
    const cta = { label: "Go", action: { type: "url", href: "https://example.com" } };
    expect(failureOf(feed({ moments: [testMoment("m", { cta })] }))).toBe("invalid");
    expect(failureOf(feed({ retiredIds: ["hello"] }))).toBe("invalid");
  });

  it("requires window ends only for the built-in moments file", () => {
    const open = feed({
      moments: [testMoment("m", { window: { from: "2027-01-01T00:00:00Z", timezone: "utc" } })],
    });
    expect(validateMomentsFeedValue(open).ok).toBe(true);
    const bundled = validateMomentsFeedValue(open, { requireWindowEnd: true });
    expect(bundled).toMatchObject({ ok: false, issues: [{ path: "moments[0].window.to" }] });
  });

  it("rejects a generatedAt more than 24 hours ahead of the given clock", () => {
    const now = new Date("2027-01-01T00:00:00Z");
    const at = (generatedAt: string) => validateMomentsFeedValue(feed({ generatedAt }), { now });
    expect(at("2027-01-02T00:00:00Z").ok).toBe(true);
    expect(at("2027-01-02T00:00:01Z")).toMatchObject({
      ok: false,
      failure: "invalid",
      issues: [{ path: "generatedAt" }],
    });
    // Without a clock (fixtures, authored content) the stamp is not compared.
    expect(validateMomentsFeedValue(feed({ generatedAt: "2099-01-01T00:00:00Z" })).ok).toBe(true);
    expect(isMomentsFeedStampAhead("2099-01-01T00:00:00Z", now.getTime())).toBe(true);
    expect(isMomentsFeedStampAhead("2027-01-01T12:00:00Z", now.getTime())).toBe(false);
    expect(isMomentsFeedStampAhead("not a stamp", now.getTime())).toBe(false);
  });

  it("rejects lone surrogate escapes like serde_json, but accepts pairs", () => {
    const text = (title: string) =>
      JSON.stringify(feed()).replace('"title":"Hello"', `"title":"${title}"`);
    expect(text("x")).toContain('"title":"x"');
    expect(validateMomentsFeedText(text("\\ud83d"))).toMatchObject({ failure: "json" });
    expect(validateMomentsFeedText(text("\\ude00"))).toMatchObject({ failure: "json" });
    expect(validateMomentsFeedText(text("\\ud83d\\ude00")).ok).toBe(true);
    // An escaped backslash followed by "ud800" is plain text, not an escape.
    expect(validateMomentsFeedText(text("\\\\ud800")).ok).toBe(true);
  });

  it("reports every issue with a path", () => {
    const bad = feed({
      generatedAt: "2027-01-01T00:00:00",
      moments: [testMoment("Bad_Id", { weight: 11, message: { title: "t".repeat(81) } })],
    });
    const result = validateMomentsFeedValue(bad);
    expect(result.ok ? [] : result.issues.map((issue) => issue.path)).toEqual([
      "generatedAt",
      "moments[0].id",
      "moments[0].weight",
      "moments[0].message.title",
    ]);
  });
});
