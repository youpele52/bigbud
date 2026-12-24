import type {
  KeybindingCommand,
  KeybindingRule,
  KeybindingShortcut,
  KeybindingWhenNode,
  ResolvedKeybindingsConfig,
} from "@bigbud/contracts/server/keybindings.ts";
import { parseKeybindingShortcut, parseKeybindingWhenExpression } from "./keybindings.parser";

export {
  encodeShortcut,
  encodeWhenAst,
  normalizeKeyToken,
  parseKeybindingShortcut,
  parseKeybindingWhenExpression,
} from "./keybindings.parser";

export interface ShortcutEventLike {
  type?: string;
  code?: string;
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  isComposing?: boolean;
  keyCode?: number;
  getModifierState?: (key: string) => boolean;
}

export interface ShortcutMatchContext {
  terminalFocus: boolean;
  terminalOpen: boolean;
  [key: string]: boolean;
}

export interface ShortcutMatchOptions {
  platform?: string;
  context?: Partial<ShortcutMatchContext>;
}

const EVENT_CODE_KEY_ALIASES: Readonly<Record<string, readonly string[]>> = {
  BracketLeft: ["["],
  BracketRight: ["]"],
  Digit0: ["0"],
  Digit1: ["1"],
  Digit2: ["2"],
  Digit3: ["3"],
  Digit4: ["4"],
  Digit5: ["5"],
  Digit6: ["6"],
  Digit7: ["7"],
  Digit8: ["8"],
  Digit9: ["9"],
};

const KNOWN_CONTEXT_NAMES = new Set(["terminalFocus", "terminalOpen", "isMac"]);

function isMacPlatform(platform: string): boolean {
  return /Mac|iPhone|iPad|iPod/i.test(platform);
}

function normalizeEventKey(key: string): string {
  const normalized = key.toLowerCase();
  return normalized === "esc" ? "escape" : normalized;
}

function resolveEventKeys(event: ShortcutEventLike): Set<string> {
  const keys = new Set([normalizeEventKey(event.key)]);
  if (event.code?.startsWith("Key") && event.code.length === 4) {
    keys.add(event.code.slice(3).toLowerCase());
  }
  for (const alias of EVENT_CODE_KEY_ALIASES[event.code ?? ""] ?? []) keys.add(alias);
  return keys;
}

export function evaluateKeybindingWhen(
  node: KeybindingWhenNode | undefined,
  context: Readonly<Record<string, boolean>>,
): boolean {
  if (!node) return true;
  switch (node.type) {
    case "identifier":
      if (node.name === "true") return true;
      if (node.name === "false") return false;
      return KNOWN_CONTEXT_NAMES.has(node.name) && Object.hasOwn(context, node.name)
        ? context[node.name] === true
        : false;
    case "not":
      return !evaluateKeybindingWhen(node.node, context);
    case "and":
      return (
        evaluateKeybindingWhen(node.left, context) && evaluateKeybindingWhen(node.right, context)
      );
    case "or":
      return (
        evaluateKeybindingWhen(node.left, context) || evaluateKeybindingWhen(node.right, context)
      );
  }
}

export function shortcutConflictKey(shortcut: KeybindingShortcut, platform: string): string {
  const useMetaForMod = isMacPlatform(platform);
  const metaKey = shortcut.metaKey || (shortcut.modKey && useMetaForMod);
  const ctrlKey = shortcut.ctrlKey || (shortcut.modKey && !useMetaForMod);
  return [
    shortcut.key,
    metaKey ? "meta" : "",
    ctrlKey ? "ctrl" : "",
    shortcut.shiftKey ? "shift" : "",
    shortcut.altKey ? "alt" : "",
  ].join("|");
}

export function matchesShortcutModifiers(
  event: ShortcutEventLike,
  shortcut: KeybindingShortcut,
  platform: string,
): boolean {
  if (event.isComposing || event.keyCode === 229 || event.getModifierState?.("AltGraph"))
    return false;
  const useMetaForMod = isMacPlatform(platform);
  const expectedMeta = shortcut.metaKey || (shortcut.modKey && useMetaForMod);
  const expectedCtrl = shortcut.ctrlKey || (shortcut.modKey && !useMetaForMod);
  return (
    event.metaKey === expectedMeta &&
    event.ctrlKey === expectedCtrl &&
    event.shiftKey === shortcut.shiftKey &&
    event.altKey === shortcut.altKey
  );
}

function shortcutMatchesEvent(
  event: ShortcutEventLike,
  shortcut: KeybindingShortcut,
  platform: string,
): boolean {
  return (
    matchesShortcutModifiers(event, shortcut, platform) && resolveEventKeys(event).has(shortcut.key)
  );
}

function resolveContext(options?: ShortcutMatchOptions): ShortcutMatchContext {
  const platform = options?.platform ?? "";
  return {
    terminalFocus: false,
    terminalOpen: false,
    ...options?.context,
    isMac: isMacPlatform(platform),
  };
}

export function resolveShortcutCommand(
  event: ShortcutEventLike,
  keybindings: ResolvedKeybindingsConfig,
  options?: ShortcutMatchOptions,
): KeybindingCommand | null {
  const platform = options?.platform ?? "";
  const context = resolveContext(options);
  for (let index = keybindings.length - 1; index >= 0; index -= 1) {
    const binding = keybindings[index];
    if (!binding || !evaluateKeybindingWhen(binding.whenAst, context)) continue;
    if (shortcutMatchesEvent(event, binding.shortcut, platform)) return binding.command;
  }
  return null;
}

export function formatShortcutLabel(shortcut: KeybindingShortcut, platform: string): string {
  const key =
    shortcut.key === " "
      ? "Space"
      : shortcut.key.length === 1
        ? shortcut.key.toUpperCase()
        : shortcut.key === "escape"
          ? "Esc"
          : shortcut.key === "arrowup"
            ? "Up"
            : shortcut.key === "arrowdown"
              ? "Down"
              : shortcut.key === "arrowleft"
                ? "Left"
                : shortcut.key === "arrowright"
                  ? "Right"
                  : shortcut.key.slice(0, 1).toUpperCase() + shortcut.key.slice(1);
  const useMetaForMod = isMacPlatform(platform);
  const showMeta = shortcut.metaKey || (shortcut.modKey && useMetaForMod);
  const showCtrl = shortcut.ctrlKey || (shortcut.modKey && !useMetaForMod);
  if (useMetaForMod) {
    return `${showCtrl ? "⌃" : ""}${shortcut.altKey ? "⌥" : ""}${shortcut.shiftKey ? "⇧" : ""}${showMeta ? "⌘" : ""}${key}`;
  }
  const parts: string[] = [];
  if (showCtrl) parts.push("Ctrl");
  if (shortcut.altKey) parts.push("Alt");
  if (shortcut.shiftKey) parts.push("Shift");
  if (showMeta) parts.push("Meta");
  parts.push(key);
  return parts.join("+");
}

function canonicalKey(shortcut: KeybindingShortcut): string {
  return shortcut.key.toLowerCase() === "esc" ? "escape" : shortcut.key.toLowerCase();
}

export function rulesOverlapOnPlatform(
  left: KeybindingRule,
  right: KeybindingRule,
  platform: string,
): boolean {
  const leftShortcut = parseKeybindingShortcut(left.key);
  const rightShortcut = parseKeybindingShortcut(right.key);
  if (!leftShortcut || !rightShortcut || canonicalKey(leftShortcut) !== canonicalKey(rightShortcut))
    return false;
  if (shortcutConflictKey(leftShortcut, platform) !== shortcutConflictKey(rightShortcut, platform))
    return false;
  const leftWhen = left.when ? parseKeybindingWhenExpression(left.when) : undefined;
  const rightWhen = right.when ? parseKeybindingWhenExpression(right.when) : undefined;
  if ((left.when && !leftWhen) || (right.when && !rightWhen)) return false;
  for (const terminalFocus of [false, true]) {
    for (const terminalOpen of [false, true]) {
      const context = { terminalFocus, terminalOpen, isMac: isMacPlatform(platform) };
      if (
        evaluateKeybindingWhen(leftWhen ?? undefined, context) &&
        evaluateKeybindingWhen(rightWhen ?? undefined, context)
      )
        return true;
    }
  }
  return false;
}

export function hasOverlappingShortcutContext(
  left: KeybindingRule,
  right: KeybindingRule,
): boolean {
  return (
    rulesOverlapOnPlatform(left, right, "MacIntel") || rulesOverlapOnPlatform(left, right, "Linux")
  );
}
