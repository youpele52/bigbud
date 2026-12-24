import { describe, expect, it } from "vitest";

import { resolveAutoApproveDeadline, secondsUntil } from "./useAutoApproveCountdown.logic";

const CREATED_AT = "2026-12-22T10:00:00.000Z";
const CREATED_MS = Date.parse(CREATED_AT);

function deadline(requestId: string, now: number, createdAt = CREATED_AT) {
  return resolveAutoApproveDeadline({ requestId, createdAt, autoApproveAfterMs: 30_000, now });
}

describe("auto-approve countdown", () => {
  it("anchors the deadline on the request creation time", () => {
    expect(deadline("anchored", CREATED_MS)).toBe(CREATED_MS + 30_000);
  });

  it("shows the reduced time when the request is opened late", () => {
    const now = CREATED_MS + 20_000;
    expect(secondsUntil(deadline("late", now), now)).toBe(10);
  });

  it("reaches and stays at zero after the deadline", () => {
    const now = CREATED_MS + 90_000;
    expect(secondsUntil(deadline("expired", now), now)).toBe(0);
  });

  it("starts at first sight when the client clock is behind, without resetting later", () => {
    const now = CREATED_MS - 60_000;
    expect(deadline("skewed", now)).toBe(now + 30_000);
    expect(deadline("skewed", CREATED_MS + 5_000)).toBe(now + 30_000);
  });

  it("starts at first sight when the creation time cannot be parsed", () => {
    expect(deadline("invalid", 1_000, "not a date")).toBe(31_000);
    expect(deadline("invalid", 9_000, "not a date")).toBe(31_000);
  });

  it("forgets the oldest first-sight deadline beyond its bound", () => {
    expect(deadline("evicted", 1_000, "")).toBe(31_000);
    for (let index = 0; index < 256; index += 1) deadline(`filler-${index}`, 1_000, "");
    expect(deadline("evicted", 2_000, "")).toBe(32_000);
  });
});
