/**
 * Fixture parity with the Rust validator (`crates/bigbud-moments/tests/fixtures.rs`
 * reads the same files), plus the committed outputs of the Rust CLI. Each invalid
 * fixture must fail for the reason recorded in `fixtures/invalid-reasons.json`
 * (failure kind, plus the first issue path for rule failures) in both validators.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import bundled from "./bundled.generated.json";
import { validateMomentsFeedText, validateMomentsFeedValue } from "./validate";

const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));
const fixturesDir = join(repoRoot, "crates/bigbud-moments/fixtures");

interface ExpectedFailure {
  readonly failure: string;
  readonly path?: string;
}

const expectedFailures: Readonly<Record<string, ExpectedFailure>> = JSON.parse(
  readFileSync(join(fixturesDir, "invalid-reasons.json"), "utf8"),
);

const fixtures = (kind: "valid" | "invalid") =>
  readdirSync(join(fixturesDir, kind))
    .filter((name) => name.endsWith(".json"))
    .toSorted()
    .map((name) => [name, readFileSync(join(fixturesDir, kind, name))] as const);

describe("moments fixture parity", () => {
  it("finds fixtures of both kinds", () => {
    expect(fixtures("valid").length).toBeGreaterThan(0);
    expect(fixtures("invalid").length).toBeGreaterThan(0);
  });

  it.each(fixtures("valid"))("accepts valid/%s", (_name, bytes) => {
    const result = validateMomentsFeedText(bytes);
    expect(result.ok ? [] : result.issues).toEqual([]);
  });

  it("records a reason for exactly the invalid fixtures", () => {
    expect(Object.keys(expectedFailures).toSorted()).toEqual(
      fixtures("invalid").map(([name]) => name),
    );
  });

  it.each(fixtures("invalid"))("rejects invalid/%s for its recorded reason", (name, bytes) => {
    const result = validateMomentsFeedText(bytes);
    const expected = expectedFailures[name];
    expect(result.ok).toBe(false);
    if (result.ok || !expected) return;
    expect(result.failure).toBe(expected.failure);
    if (expected.path !== undefined) expect(result.issues[0]?.path).toBe(expected.path);
  });
});

describe("Rust CLI outputs", () => {
  it("validates the built remote feed", () => {
    const feed = readFileSync(join(repoRoot, "apps/marketing/public/moments/v1/feed.json"));
    const result = validateMomentsFeedText(feed);
    expect(result.ok ? [] : result.issues).toEqual([]);
  });

  it("validates the generated built-in moments, which must all end", () => {
    const result = validateMomentsFeedValue(bundled, { requireWindowEnd: true });
    expect(result.ok ? [] : result.issues).toEqual([]);
    expect(result.ok && result.feed.moments.length).toBeGreaterThan(0);
  });
});
