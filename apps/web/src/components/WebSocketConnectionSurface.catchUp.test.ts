import { describe, expect, it } from "vitest";

import { buildCatchUpToast, describeCatchUp } from "./WebSocketConnectionSurface.catchUp";

describe("WebSocketConnectionSurface.catchUp", () => {
  it("counts the missed updates between the cursor and the replay target", () => {
    expect(describeCatchUp({ fromSequence: 10, targetSequence: 11 })).toBe(
      "Applying 1 missed update from the last applied event.",
    );
    expect(describeCatchUp({ fromSequence: 10, targetSequence: 42 })).toBe(
      "Applying 32 missed updates from the last applied event.",
    );
  });

  it("uses the blue in-progress toast type and stays until replay finishes", () => {
    expect(buildCatchUpToast({ fromSequence: 0, targetSequence: 3 })).toMatchObject({
      type: "loading",
      title: "Catching up",
      timeout: 0,
    });
  });
});
