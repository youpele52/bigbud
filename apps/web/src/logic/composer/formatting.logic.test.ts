import { describe, expect, it } from "vitest";

import { formatComposerText } from "./formatting.logic";

describe("formatComposerText", () => {
  it("formats lines that hold mentions", () => {
    expect(formatComposerText("@src/a.ts now", 0, 0, "bullets")?.text).toBe("- @src/a.ts now");
  });

  it("refuses inline markers that would become part of a mention", () => {
    const text = "see @src/a.ts now";
    expect(formatComposerText(text, 4, 13, "bold")).toBeNull();
    expect(formatComposerText(text, 13, 13, "bold")).toBeNull();
    expect(formatComposerText(text, 14, 17, "bold")?.text).toBe("see @src/a.ts **now**");
  });
});
