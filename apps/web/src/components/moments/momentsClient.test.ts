import { beforeEach, describe, expect, it } from "vitest";

import {
  MOMENTS_LAST_SEEN_VERSION_KEY,
  readLocalMoments,
  recordMomentVersionSeen,
} from "./momentsClient";

const december = new Date(2026, 11, 25, 12);

describe("desktop local moment triggers", () => {
  beforeEach(() => {
    if (typeof localStorage !== "undefined") localStorage.removeItem(MOMENTS_LAST_SEEN_VERSION_KEY);
  });

  it("offers no update moment on a first run, then one after the version moves forward", () => {
    expect(readLocalMoments(december, "0.5.0").some((m) => m.id.startsWith("app-updated"))).toBe(
      false,
    );
    recordMomentVersionSeen("0.5.0");
    const update = readLocalMoments(december, "0.5.1").find((m) => m.id.startsWith("app-updated"));
    expect(update?.cta?.action).toEqual({ type: "whatsNew" });
    expect(update?.audience?.platforms).toEqual(["desktop"]);
    recordMomentVersionSeen("0.5.1");
    expect(readLocalMoments(december, "0.5.1").some((m) => m.id.startsWith("app-updated"))).toBe(
      false,
    );
  });
});
