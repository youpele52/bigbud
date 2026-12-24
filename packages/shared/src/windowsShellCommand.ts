import * as ChildProcess from "effect/process/ChildProcess";

/** cmd.exe metacharacters, caret-escaped after an argument is quoted. */
const CMD_META_CHARS = /([()\][%!^"`<>&|;, *?])/g;

/**
 * Escapes one word for cmd.exe and for the target's `CommandLineToArgvW` parsing:
 * backslashes before quotes are doubled, the word is quoted, then cmd.exe
 * metacharacters (including the quotes) are caret-escaped.
 */
export function escapeCmdArgument(word: string): string {
  let escaped = word.replace(/(\\*)"/g, '$1$1\\"');
  // Double trailing backslashes so they cannot escape the closing quote.
  escaped = escaped.replace(/(\\*)$/, "$1$1");
  return `"${escaped}"`.replace(CMD_META_CHARS, "^$1");
}

/**
 * The command name stays unquoted when it needs no quoting. cmd.exe gives a batch file that it
 * found on PATH through a quoted name the current directory as `%~dp0`, and `npm.cmd` looks for
 * its own files there.
 */
const escapeCmdCommand = (command: string): string =>
  /^[\w.-]+$/.test(command) ? command : escapeCmdArgument(command);

export interface ShellSafeCommand {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly shell: boolean;
}

/**
 * Effect 4.2's spawner rejects `shell` together with an argument array. Windows CLIs are
 * often `.cmd` shims that only cmd.exe can start, so when `useShell` is set (by default on
 * Windows) this returns one escaped command line to run with `shell: true`. Otherwise the
 * command and arguments pass through unchanged and no shell is used.
 */
export function toShellSafeCommand(
  command: string,
  args: ReadonlyArray<string>,
  useShell: boolean = process.platform === "win32",
): ShellSafeCommand {
  if (!useShell) return { command, args: [...args], shell: false };
  return {
    command: [escapeCmdCommand(command), ...args.map(escapeCmdArgument)].join(" "),
    args: [],
    shell: true,
  };
}

/**
 * `ChildProcess.make` for CLIs that may be `.cmd` shims on Windows. Runs through cmd.exe
 * with one escaped command line on Windows and spawns directly elsewhere.
 */
export const makeShellSafeCommand = (
  command: string,
  args: ReadonlyArray<string>,
  options: Omit<ChildProcess.CommandOptions, "shell"> = {},
): ChildProcess.StandardCommand => {
  const resolved = toShellSafeCommand(command, args);
  return ChildProcess.make(resolved.command, resolved.args, { ...options, shell: resolved.shell });
};
