import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { readMarketingFeed, selectHomeMoment } from "./homeMoment";

const NOW = new Date("2027-01-05T12:00:00Z");
const first = () => 0;

const moment = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  slot: "home",
  window: { from: "2027-01-01T00:00:00Z", to: "2027-02-01T00:00:00Z", timezone: "utc" },
  audience: { platforms: ["marketing"] },
  message: { title: `Title ${id}` },
  ...overrides,
});

const feedText = (moments: unknown[]) =>
  JSON.stringify({
    schemaVersion: 1,
    generatedAt: "2027-01-01T00:00:00Z",
    moments,
    retiredIds: [],
  });

describe("selectHomeMoment", () => {
  it("renders a live marketing moment with its allowlisted link, escaped", () => {
    const selected = selectHomeMoment(
      feedText([
        moment("site", {
          message: { title: `<b>New</b> & "shiny"` },
          cta: { label: "Read", action: { type: "url", href: "https://bigbud.app/changelog" } },
          effect: { preset: "glow", intensity: "low" },
        }),
      ]),
      { now: NOW, random: first },
    );
    expect(selected?.id).toBe("site");
    expect(selected?.markup).toContain("&lt;b&gt;New&lt;/b&gt; &amp; &quot;shiny&quot;");
    expect(selected?.markup).toContain('href="https://bigbud.app/changelog"');
    expect(selected?.markup).toContain("bigbud-moment-effect--glow");
    expect(selected?.markup).not.toContain("<b>");
  });

  it("renders nothing without a live, explicitly marketing-audience moment", () => {
    const text = feedText([
      moment("app-only", { audience: { platforms: ["desktop", "mobileWeb"] } }),
      moment("no-audience", { audience: undefined }),
      moment("ended", {
        window: { from: "2026-01-01T00:00:00Z", to: "2026-02-01T00:00:00Z", timezone: "utc" },
      }),
      moment("upcoming", { window: { from: "2027-06-01T00:00:00Z", timezone: "utc" } }),
    ]);
    expect(selectHomeMoment(text, { now: NOW, random: first })).toBeNull();
    expect(selectHomeMoment(feedText([]), { now: NOW, random: first })).toBeNull();
  });

  it("hides CTAs the marketing site does not support", () => {
    const selected = selectHomeMoment(
      feedText([
        moment("prefill", { cta: { label: "Try", action: { type: "prefill", text: "hi" } } }),
      ]),
      { now: NOW, random: first },
    );
    expect(selected?.markup).not.toContain("<a ");
    expect(selected?.markup).not.toContain("Try");
  });

  it("picks one moment, weighted", () => {
    const text = feedText([moment("a"), moment("b", { weight: 3 })]);
    expect(selectHomeMoment(text, { now: NOW, random: () => 0.1 })?.id).toBe("a");
    expect(selectHomeMoment(text, { now: NOW, random: () => 0.9 })?.id).toBe("b");
  });

  it("fails on an invalid feed so the build fails", () => {
    expect(() => selectHomeMoment("not json", { now: NOW, random: first })).toThrow(/json/);
    const badLink = feedText([
      moment("bad", { cta: { label: "Go", action: { type: "url", href: "https://example.com" } } }),
    ]);
    expect(() => readMarketingFeed(badLink)).toThrow(/Invalid moments feed \(invalid\)/);
    expect(() => readMarketingFeed(JSON.stringify({ schemaVersion: 2 }))).toThrow(/schemaVersion/);
  });

  it("fails on a feed stamped more than a day after the build time", () => {
    const future = feedText([]).replace("2027-01-01T00:00:00Z", "2027-01-07T00:00:00Z");
    expect(() => selectHomeMoment(future, { now: NOW, random: first })).toThrow(/generatedAt/);
    expect(selectHomeMoment(feedText([]), { now: NOW, random: first })).toBeNull();
  });

  it("accepts the committed feed", () => {
    const committed = readFileSync(
      new URL("../../public/moments/v1/feed.json", import.meta.url),
      "utf8",
    );
    expect(readMarketingFeed(committed).schemaVersion).toBe(1);
  });
});
