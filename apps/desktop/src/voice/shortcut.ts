import type { Input } from "electron";
import type { ResolvedKeybindingsConfig } from "@bigbud/contracts/server/keybindings.ts";
import {
  evaluateKeybindingWhen,
  parseKeybindingShortcut,
  shortcutConflictKey,
} from "@bigbud/shared/keybindings";

export function shortcutChord(value: string, mac = process.platform === "darwin") {
  const binding = parseKeybindingShortcut(
    value
      .replace(/\b(commandorcontrol|cmdorctrl)\b/gi, "mod")
      .replace(/\b(command|super)\b/gi, "meta"),
  );
  if (!binding) throw new Error("Invalid voice shortcut.");
  const key = binding.key === " " ? "Space" : binding.key.toUpperCase();
  const control = binding.ctrlKey || (!mac && binding.modKey);
  const meta = binding.metaKey || (mac && binding.modKey);
  if (
    !/^(?:Space|[A-Z0-9]|F(?:[1-9]|1\d|2[0-4]))$/.test(key) ||
    !(control || meta || binding.altKey || binding.shiftKey)
  )
    throw new Error("Unsupported voice shortcut.");
  return { key, control, meta, shift: binding.shiftKey, alt: binding.altKey };
}
export function shortcutIdentity(value: string, platform = process.platform) {
  const { key, control, meta, alt, shift } = shortcutChord(value, platform === "darwin");
  return shortcutConflictKey(
    {
      key: key === "Space" ? " " : key.toLowerCase(),
      ctrlKey: control,
      metaKey: meta,
      altKey: alt,
      shiftKey: shift,
      modKey: false,
    },
    platform === "darwin" ? "MacIntel" : "Win32",
  );
}
export function shortcutConflict(
  value: string,
  bindings: ResolvedKeybindingsConfig,
  platform = process.platform,
) {
  const id = shortcutIdentity(value, platform);
  const chord = shortcutChord(value, platform === "darwin");
  if (
    (platform === "win32" && (chord.key === "F12" || chord.meta)) ||
    (chord.alt && chord.key === "F4") ||
    (platform === "darwin" &&
      chord.meta &&
      !chord.control &&
      !chord.alt &&
      ["Q", "H", "Space"].includes(chord.key))
  )
    return "reserved";
  const isMac = platform === "darwin";
  return bindings.find(
    (b) =>
      shortcutConflictKey(b.shortcut, isMac ? "MacIntel" : "Win32") === id &&
      [false, true].some((terminalOpen) =>
        [false, true].some((terminalFocus) =>
          evaluateKeybindingWhen(b.whenAst, { isMac, terminalOpen, terminalFocus }),
        ),
      ),
  )?.command;
}
export function shortcutSuggestions(
  value: string,
  bindings: ResolvedKeybindingsConfig,
  platform = process.platform,
) {
  const id = shortcutIdentity(value, platform);
  return ["Alt+V", "Alt+Shift+D", "Alt+Shift+R", "Alt+Shift+M", "Alt+Shift+K"]
    .filter((s) => shortcutIdentity(s, platform) !== id && !shortcutConflict(s, bindings, platform))
    .slice(0, 3);
}
export function matchesVoiceShortcut(
  input: Pick<
    Input,
    "alt" | "meta" | "control" | "shift" | "code" | "key" | "isAutoRepeat" | "isComposing" | "type"
  >,
  shortcut: string,
  mac = process.platform === "darwin",
) {
  if (input.type !== "keyDown" || input.isAutoRepeat || input.isComposing) return false;
  const chord = shortcutChord(shortcut, mac);
  return (
    input.meta === chord.meta &&
    input.control === chord.control &&
    input.shift === chord.shift &&
    input.alt === chord.alt &&
    input.code.replace(/^(Key|Digit)/, "") === chord.key
  );
}
