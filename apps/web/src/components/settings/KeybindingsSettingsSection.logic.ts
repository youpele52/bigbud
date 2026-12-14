import {
  MAX_KEYBINDINGS_COUNT,
  type KeybindingRule,
  type KeybindingShortcut,
} from "@bigbud/contracts/server/keybindings.ts";
import {
  encodeShortcut,
  formatShortcutLabel,
  parseKeybindingShortcut,
  rulesOverlapOnPlatform,
} from "@bigbud/shared/keybindings";
import {
  keybindingCommandCategory,
  keybindingCommandLabel,
} from "@bigbud/shared/keybindings/commands";

export interface EditableKeybindings {
  readonly revision: string;
  readonly rules: readonly KeybindingRule[];
  readonly defaults: readonly KeybindingRule[];
}

export interface KeybindingRow {
  readonly rule: KeybindingRule;
  readonly index: number;
  readonly source: "default" | "custom";
  readonly omitted?: boolean;
  readonly shadowed: boolean;
  readonly conflicts: readonly string[];
}

export interface DisplayRule {
  readonly rule: KeybindingRule;
  readonly sourceIndex: number | null;
}

export function effectiveRulesForDisplay(
  rules: readonly KeybindingRule[],
  defaults: readonly KeybindingRule[],
): readonly DisplayRule[] {
  const overriddenCommands = new Set(rules.map((rule) => rule.command));
  const inherited = defaults
    .filter((rule) => !overriddenCommands.has(rule.command))
    .map((rule) => ({ rule, sourceIndex: null }));
  return [...inherited, ...rules.map((rule, sourceIndex) => ({ rule, sourceIndex }))];
}

export function editEffectiveRule(
  rules: readonly KeybindingRule[],
  defaults: readonly KeybindingRule[],
  displayed: readonly DisplayRule[],
  index: number,
  key: string,
): readonly KeybindingRule[] {
  const selected = displayed[index];
  if (!selected) return rules;
  if (selected.sourceIndex !== null) {
    return replaceRule(rules, selected.sourceIndex, key);
  }
  const materialized = defaults.filter((rule) => rule.command === selected.rule.command);
  const selectedIndex = materialized.findIndex((rule) => ruleMatches(rule, selected.rule));
  if (selectedIndex < 0) return rules;
  const replacement = [...materialized];
  replacement[selectedIndex] = { ...replacement[selectedIndex]!, key };
  return [...rules, ...replacement];
}

export function commandLabel(command: string): string {
  return keybindingCommandLabel(command);
}

export function commandCategory(command: string): string {
  return keybindingCommandCategory(command);
}

export function ruleMatches(left: KeybindingRule, right: KeybindingRule): boolean {
  return left.key === right.key && left.command === right.command && left.when === right.when;
}

export function rowsForRules(
  rules: readonly KeybindingRule[],
  defaults: readonly KeybindingRule[],
  platform: string,
): readonly KeybindingRow[] {
  const firstActive = Math.max(0, rules.length - MAX_KEYBINDINGS_COUNT);
  return rules.map((rule, index) => {
    const conflicts: string[] = [];
    let shadowed = false;
    const omitted = index < firstActive;
    if (!omitted)
      rules.forEach((other, otherIndex) => {
        if (
          otherIndex < firstActive ||
          otherIndex === index ||
          !rulesOverlapOnPlatform(rule, other, platform)
        )
          return;
        if (otherIndex > index) shadowed = true;
        if (other.command !== rule.command) conflicts.push(commandLabel(other.command));
      });
    return {
      rule,
      index,
      omitted,
      source: defaults.some((candidate) => ruleMatches(candidate, rule)) ? "default" : "custom",
      shadowed,
      conflicts,
    };
  });
}

export function replaceRule(
  rules: readonly KeybindingRule[],
  index: number,
  key: string,
): readonly KeybindingRule[] {
  return rules.map((rule, rowIndex) => (rowIndex === index ? { ...rule, key } : rule));
}

export function resetCommand(
  rules: readonly KeybindingRule[],
  command: string,
): readonly KeybindingRule[] {
  return rules.filter((rule) => rule.command !== command);
}

export function resetAllRules(): readonly KeybindingRule[] {
  return [];
}

export type ShortcutCaptureEvent = Pick<
  KeyboardEvent,
  | "key"
  | "metaKey"
  | "ctrlKey"
  | "shiftKey"
  | "altKey"
  | "isComposing"
  | "keyCode"
  | "getModifierState"
>;

export function shortcutFromKeyboardEvent(event: ShortcutCaptureEvent): KeybindingShortcut | null {
  if (
    event.isComposing ||
    event.keyCode === 229 ||
    event.getModifierState("AltGraph") ||
    ["Control", "Alt", "Shift", "Meta"].includes(event.key)
  ) {
    return null;
  }
  const key = event.key === " " ? "space" : event.key.toLowerCase();
  if (!key || key.length > 32 || key === "unidentified") return null;
  return {
    key,
    metaKey: event.metaKey,
    ctrlKey: event.ctrlKey,
    shiftKey: event.shiftKey,
    altKey: event.altKey,
    modKey: false,
  };
}

export function encodeRecordedShortcut(shortcut: KeybindingShortcut): string | null {
  return encodeShortcut(shortcut);
}

export function recordedShortcutLabel(shortcut: KeybindingShortcut, platform: string): string {
  return formatShortcutLabel(shortcut, platform);
}

export function shortcutLabel(value: string, platform: string): string {
  const shortcut = parseKeybindingShortcut(value);
  return shortcut ? formatShortcutLabel(shortcut, platform) : value || "Unassigned";
}
