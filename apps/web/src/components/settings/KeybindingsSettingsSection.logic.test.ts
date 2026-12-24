import { describe, expect, it } from "vitest";
import type { KeybindingRule } from "@bigbud/contracts/server/keybindings.ts";
import {
  commandLabel,
  editEffectiveRule,
  effectiveRulesForDisplay,
  encodeRecordedShortcut,
  replaceRule,
  resetAllRules,
  resetCommand,
  rowsForRules,
  shortcutFromKeyboardEvent,
  type ShortcutCaptureEvent,
} from "./KeybindingsSettingsSection.logic";

const defaults: readonly KeybindingRule[] = [
  { key: "mod+j", command: "terminal.toggle", when: "!terminalFocus || isMac" },
  { key: "mod+f", command: "search.toggle" },
];

describe("KeybindingsSettingsSection logic", () => {
  it("labels regular actions and project scripts", () => {
    expect(commandLabel("terminal.toggle")).toBe("Terminal · Toggle");
    expect(commandLabel("script.build-app.run")).toBe("Project script: build-app");
  });

  it("marks default matches, custom entries, conflicts, and shadowed rows", () => {
    const rules: readonly KeybindingRule[] = [
      defaults[0]!,
      { key: "mod+j", command: "sidebar.toggle", when: "terminalOpen" },
      { key: "mod+j", command: "terminal.new", when: "terminalOpen" },
    ];
    const rows = rowsForRules(rules, defaults, "MacIntel");
    expect(rows.map((row) => row.source)).toEqual(["default", "custom", "custom"]);
    expect(rows.map((row) => row.shadowed)).toEqual([true, true, false]);
    expect(rows[1]?.conflicts).toContain("Terminal · Toggle");
  });

  it("keeps omitted defaults visible without reporting inactive conflicts", () => {
    const custom = Array.from(
      { length: 256 },
      () => ({ key: "mod+f", command: "sidebar.toggle" }) as const,
    );
    const rows = rowsForRules([defaults[1]!, ...custom], defaults, "MacIntel");
    expect(rows[0]).toMatchObject({ omitted: true, conflicts: [], shadowed: false });
    expect(rows[1]).toMatchObject({ omitted: false, conflicts: [] });
  });

  it("does not report Mac-only overlap on a non-Mac client", () => {
    const rules: readonly KeybindingRule[] = [
      defaults[1]!,
      { key: "mod+f", command: "sidebar.toggle", when: "isMac" },
    ];
    expect(rowsForRules(rules, defaults, "Linux")[0]).toMatchObject({
      shadowed: false,
      conflicts: [],
    });
    expect(rowsForRules(rules, defaults, "MacIntel")[0]?.shadowed).toBe(true);
  });

  it("preserves sibling rows when editing and resetting a command", () => {
    const rules: readonly KeybindingRule[] = [
      defaults[0]!,
      { key: "mod+shift+j", command: "terminal.toggle", when: "terminalFocus" },
      defaults[1]!,
    ];
    expect(replaceRule(rules, 1, "ctrl+shift+j")).toEqual([
      defaults[0],
      { ...rules[1], key: "ctrl+shift+j" },
      defaults[1],
    ]);
    expect(resetCommand(rules, "terminal.toggle")).toEqual([defaults[1]]);
    expect(resetCommand(rules, "sidebar.toggle")).toEqual(rules);
  });

  it("shows inherited defaults and materializes all siblings when editing one", () => {
    const siblingDefaults: readonly KeybindingRule[] = [
      { key: "mod+j", command: "terminal.toggle", when: "!terminalFocus" },
      { key: "mod+j", command: "terminal.toggle", when: "terminalFocus" },
      defaults[1]!,
    ];
    const sourceRules: readonly KeybindingRule[] = [defaults[1]!];
    const display = effectiveRulesForDisplay(sourceRules, siblingDefaults);
    expect(display.map((entry) => entry.rule.command)).toEqual([
      "terminal.toggle",
      "terminal.toggle",
      "search.toggle",
    ]);
    expect(editEffectiveRule(sourceRules, siblingDefaults, display, 0, "mod+shift+j")).toEqual([
      defaults[1],
      { key: "mod+shift+j", command: "terminal.toggle", when: "!terminalFocus" },
      { key: "mod+j", command: "terminal.toggle", when: "terminalFocus" },
    ]);
  });

  it("clears stored overrides for bulk reset", () => {
    expect(resetAllRules()).toEqual([]);
  });

  it("records a non-modifier key and rejects composition and modifier-only input", () => {
    const base: ShortcutCaptureEvent = {
      key: "k",
      metaKey: true,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      isComposing: false,
      keyCode: 0,
      getModifierState: () => false,
    };
    const shortcut = shortcutFromKeyboardEvent(base);
    expect(shortcut).toMatchObject({ key: "k", metaKey: true, modKey: false });
    expect(encodeRecordedShortcut(shortcut!)).toBe("meta+k");
    expect(shortcutFromKeyboardEvent({ ...base, key: "Shift" })).toBeNull();
    expect(shortcutFromKeyboardEvent({ ...base, isComposing: true })).toBeNull();
  });
});
