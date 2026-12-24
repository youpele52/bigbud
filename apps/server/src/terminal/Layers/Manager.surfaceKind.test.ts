import { describe, expect, it } from "vitest";
import { terminalSurfaceKind } from "./Manager.surfaceKind.ts";

describe("terminalSurfaceKind", () => {
  it.each([
    ["local", "local"],
    ["wsl:Ubuntu", "wsl"],
    ["ssh:host=devbox&user=root&transport=direct-ssh", "direct-ssh"],
    ["ssh:host=devbox&user=root&transport=agent", "remote-agent"],
  ] as const)("classifies %s as %s", (target, kind) => {
    expect(terminalSurfaceKind(target)).toBe(kind);
  });
});
