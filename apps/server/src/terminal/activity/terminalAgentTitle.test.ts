import { expect, it } from "vitest";
import { sanitizeTerminalAgentTitle } from "./terminalAgentTitle.ts";

it("keeps short native labels and rejects misleading or excessive text", () => {
  expect(sanitizeTerminalAgentTitle("  Réparer la build 🚀  ")).toBe("Réparer la build 🚀");
  for (const title of [undefined, "   ", "a\nb", "a\x1bb", "a‮b", "a b", "x".repeat(121)]) {
    expect(sanitizeTerminalAgentTitle(title)).toBeUndefined();
  }
});
