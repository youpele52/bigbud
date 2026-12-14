import type { Input } from "electron";

export function matchesVoiceShortcut(
  input: Pick<
    Input,
    "alt" | "meta" | "control" | "shift" | "code" | "key" | "isAutoRepeat" | "isComposing" | "type"
  >,
  shortcut: string,
  mac = process.platform === "darwin",
) {
  if (input.type !== "keyDown" || input.isAutoRepeat || input.isComposing) return false;
  const keys = shortcut.toLowerCase().split("+");
  const key = keys.pop();
  const mod = keys.includes("commandorcontrol") || keys.includes("cmdorctrl");
  const meta = keys.some((s) => ["cmd", "command", "meta", "super"].includes(s)) || (mod && mac);
  const control = keys.includes("control") || keys.includes("ctrl") || (mod && !mac);
  if (
    input.meta !== meta ||
    input.control !== control ||
    input.shift !== keys.includes("shift") ||
    input.alt !== (keys.includes("alt") || keys.includes("option"))
  )
    return false;
  const physical = input.code.replace(/^(Key|Digit)/, "").toLowerCase();
  return key === physical || key === input.key.toLowerCase();
}
