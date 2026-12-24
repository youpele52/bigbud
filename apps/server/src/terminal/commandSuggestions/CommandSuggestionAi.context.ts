/**
 * The context an AI command suggestion may see: the typed line, the folder, the shell, the OS
 * family and (only while history suggestions are on) recent commands, all redacted. Never
 * terminal output.
 */
import { redactTerminalCommand } from "@bigbud/shared/terminalCommandRedaction";

import type { TerminalCommandSuggestionContext } from "../../git/Services/TextGeneration.ts";
import type { TerminalCommandContext } from "../Services/Manager.ts";

const SHELLS = new Set(["zsh", "bash", "fish", "pwsh", "powershell", "cmd", "sh", "nu"]);

/** `zsh`, `bash`, `fish`, `pwsh`, … from a label such as `/bin/zsh` or `pwsh.exe -NoLogo`. */
export function terminalShellKind(label: string | undefined): string {
  const program = label?.trim().split(/\s+/)[0] ?? "";
  const name = (program.split(/[\\/]/).pop() ?? "").toLowerCase().replace(/\.exe$/, "");
  return SHELLS.has(name) ? name : "unknown";
}

/** OS family of the pane's target; remote hosts are unknown unless already known. */
export function terminalOsFamily(
  kind: TerminalCommandContext["executionTargetKind"],
  platform: NodeJS.Platform = process.platform,
): string {
  if (kind === "wsl") return "linux";
  if (kind !== "local") return "unknown";
  if (platform === "darwin") return "macos";
  if (platform === "win32") return "windows";
  return platform === "linux" ? "linux" : "unknown";
}

/**
 * The redacted context, or undefined when redaction would change the typed line: the model
 * could not complete a line it never saw, so the request would be wasted.
 */
export function buildCommandSuggestionContext(input: {
  readonly line: string;
  readonly pane: TerminalCommandContext;
  readonly recentCommands: ReadonlyArray<string>;
  readonly platform?: NodeJS.Platform;
}): TerminalCommandSuggestionContext | undefined {
  if (redactTerminalCommand(input.line) !== input.line) return undefined;
  return {
    line: input.line,
    ...(input.pane.cwd ? { folder: redactTerminalCommand(input.pane.cwd) } : {}),
    recentCommands: input.recentCommands.map(redactTerminalCommand),
    shell: terminalShellKind(input.pane.shellLabel),
    os: terminalOsFamily(input.pane.executionTargetKind, input.platform),
  };
}
