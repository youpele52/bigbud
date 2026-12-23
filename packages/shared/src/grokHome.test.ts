import { describe, expect, it } from "vitest";

import { grokHomeDirectory } from "./grokHome.ts";

describe("grokHomeDirectory", () => {
  it("uses GROK_HOME when set and ~/.grok otherwise", () => {
    expect(grokHomeDirectory("/home/u", "/opt/grok")).toBe("/opt/grok");
    expect(grokHomeDirectory("/home/u", "  ")).toBe("/home/u/.grok");
    expect(grokHomeDirectory("/home/u", undefined)).toBe("/home/u/.grok");
  });
});
