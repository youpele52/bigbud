import type { MenuItemConstructorOptions } from "electron";
import { describe, expect, it } from "vitest";

import { buildEditMenu } from "./menuManager.template";

function flatten(
  entries: MenuItemConstructorOptions["submenu"],
): readonly MenuItemConstructorOptions[] {
  if (!Array.isArray(entries)) return [];
  return entries.flatMap((entry) => [entry, ...flatten(entry.submenu)]);
}

function roleLabels(isMac: boolean): readonly (readonly [string, string])[] {
  return flatten(buildEditMenu(isMac).submenu)
    .filter((entry) => entry.role)
    .map((entry) => [String(entry.role), String(entry.label)] as const);
}

describe("buildEditMenu", () => {
  it("mirrors Electron's macOS editMenu roles with sentence-case labels", () => {
    expect(roleLabels(true)).toEqual([
      ["undo", "Undo"],
      ["redo", "Redo"],
      ["cut", "Cut"],
      ["copy", "Copy"],
      ["paste", "Paste"],
      ["pasteAndMatchStyle", "Paste and match style"],
      ["delete", "Delete"],
      ["selectAll", "Select all"],
      ["showSubstitutions", "Show substitutions"],
      ["toggleSmartQuotes", "Smart quotes"],
      ["toggleSmartDashes", "Smart dashes"],
      ["toggleTextReplacement", "Text replacement"],
      ["startSpeaking", "Start speaking"],
      ["stopSpeaking", "Stop speaking"],
    ]);
  });

  it("mirrors Electron's Windows and Linux editMenu roles", () => {
    const menu = buildEditMenu(false);
    expect(menu.label).toBe("Edit");
    expect(roleLabels(false)).toEqual([
      ["undo", "Undo"],
      ["redo", "Redo"],
      ["cut", "Cut"],
      ["copy", "Copy"],
      ["paste", "Paste"],
      ["delete", "Delete"],
      ["selectAll", "Select all"],
    ]);
    expect(flatten(menu.submenu).map((entry) => entry.type ?? entry.role)).toEqual([
      "undo",
      "redo",
      "separator",
      "cut",
      "copy",
      "paste",
      "delete",
      "separator",
      "selectAll",
    ]);
  });

  it("keeps every item free of accelerator overrides so role defaults apply", () => {
    for (const isMac of [true, false]) {
      expect(flatten(buildEditMenu(isMac).submenu).some((entry) => entry.accelerator)).toBe(false);
    }
  });
});
