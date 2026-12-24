import type {
  ResolvedKeybindingsConfig,
  ResolvedKeybindingRule,
} from "@bigbud/contracts/server/keybindings.ts";
import {
  encodeShortcut,
  parseKeybindingShortcut,
  shortcutConflictKey,
} from "@bigbud/shared/keybindings";

const RESERVED_MENU_SHORTCUTS = ["shift+mod+c", "mod+r", "shift+mod+r", "mod+=", "mod++"];

function electronKey(key: string): string | null {
  if (/^[a-z]$/.test(key)) return key.toUpperCase();
  if (/^[0-9]$/.test(key)) return key;

  const aliases: Readonly<Record<string, string>> = {
    " ": "Space",
    "+": "Plus",
    "-": "-",
    "=": "=",
    ",": ",",
    ".": ".",
    "/": "/",
    ";": ";",
    "'": "'",
    "[": "[",
    "]": "]",
    "\\": "\\",
    "`": "`",
  };
  return aliases[key] ?? null;
}

function toElectronAccelerator(rule: ResolvedKeybindingRule, platform: string): string | null {
  const encoded = encodeShortcut(rule.shortcut);
  if (!encoded || !parseKeybindingShortcut(encoded)) return null;

  const { shortcut } = rule;
  const modifiers: string[] = [];
  if (shortcut.modKey) modifiers.push("CmdOrCtrl");
  if (shortcut.metaKey) {
    if (platform !== "darwin") return null;
    modifiers.push("Cmd");
  }
  if (shortcut.ctrlKey) modifiers.push("Control");
  if (shortcut.altKey) modifiers.push("Alt");
  if (shortcut.shiftKey) modifiers.push("Shift");

  const key = electronKey(shortcut.key);
  if (!key || modifiers.length === 0) return null;
  return [...modifiers, key].join("+");
}

export function projectSettingsAccelerator(
  bindings: ResolvedKeybindingsConfig,
  platform = process.platform,
): string | null {
  const settingsRules = bindings.filter(
    (binding) => binding.command === "settings.toggle" && binding.whenAst === undefined,
  );
  if (settingsRules.length !== 1) return null;

  const settingsRule = settingsRules[0];
  if (!settingsRule) return null;
  const conflictKey = shortcutConflictKey(settingsRule.shortcut, platform);
  if (
    bindings.some(
      (binding) =>
        binding !== settingsRule && shortcutConflictKey(binding.shortcut, platform) === conflictKey,
    )
  ) {
    return null;
  }

  if (
    RESERVED_MENU_SHORTCUTS.some((encoded) => {
      const reserved = parseKeybindingShortcut(encoded);
      return reserved && shortcutConflictKey(reserved, platform) === conflictKey;
    })
  ) {
    return null;
  }

  return toElectronAccelerator(settingsRule, platform);
}
