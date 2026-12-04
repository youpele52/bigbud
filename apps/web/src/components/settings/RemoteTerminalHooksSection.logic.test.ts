import { describe, expect, it } from "vitest";

import { RELAY_STATE_TEXT, relayStateTone } from "./RemoteTerminalHooksSection.logic";

describe("Direct SSH hook relay settings text", () => {
  it("is green only when hooks work and names a next step otherwise", () => {
    expect(relayStateTone("active")).toBe("success");
    for (const state of ["not-installed", "update-required", "unavailable", "lost"] as const) {
      expect(relayStateTone(state)).toBe("warning");
      expect(RELAY_STATE_TEXT[state]).not.toBe("");
    }
    expect(RELAY_STATE_TEXT["not-installed"]).toContain("Remote agents");
  });
});
