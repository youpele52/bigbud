import { describe, expect, it } from "vitest";

import type { ResolvedKeybindingsConfig } from "@bigbud/contracts/server/keybindings.ts";
import { projectSettingsAccelerator } from "./menuManager.shortcuts";

function binding(
  key: string,
  command: "settings.toggle" | "sidebar.toggle" = "settings.toggle",
  whenAst?: ResolvedKeybindingsConfig[number]["whenAst"],
): ResolvedKeybindingsConfig[number] {
  return {
    command,
    shortcut: {
      key,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      modKey: true,
    },
    ...(whenAst ? { whenAst } : {}),
  };
}

describe("projectSettingsAccelerator", () => {
  it("projects an unconditional settings binding with Electron platform modifiers", () => {
    expect(projectSettingsAccelerator([binding(",")], "darwin")).toBe("CmdOrCtrl+,");
    expect(projectSettingsAccelerator([binding("s")], "linux")).toBe("CmdOrCtrl+S");
  });

  it("does not project conditional, ambiguous, or conflicting shortcuts", () => {
    expect(
      projectSettingsAccelerator([
        binding(",", "settings.toggle", { type: "identifier", name: "terminalFocus" }),
      ]),
    ).toBeNull();
    expect(projectSettingsAccelerator([binding(","), binding("s")])).toBeNull();
    expect(projectSettingsAccelerator([binding("s"), binding("s", "sidebar.toggle")])).toBeNull();
    expect(projectSettingsAccelerator([binding("r")])).toBeNull();
  });

  it("omits shortcuts Electron cannot safely represent", () => {
    expect(projectSettingsAccelerator([binding("escape")])).toBeNull();
    expect(
      projectSettingsAccelerator(
        [
          {
            ...binding("s"),
            shortcut: { ...binding("s").shortcut, metaKey: true, modKey: false },
          },
        ],
        "win32",
      ),
    ).toBeNull();
  });
});
