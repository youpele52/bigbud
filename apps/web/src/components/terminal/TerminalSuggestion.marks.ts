/**
 * Reads OSC 133 shell markers for command suggestions. It only observes: the handler returns
 * false, so xterm and every other handler see the sequence unchanged.
 */
import type { IDisposable, Terminal } from "@xterm/xterm";
import {
  shellMarkParams,
  taggedShellMark,
  TERMINAL_SHELL_MARK_MAX_BODY,
  TerminalShellMarkSequence,
} from "@bigbud/shared/terminalShellMarks";

export type SuggestionMark =
  /**
   * A tagged prompt start. `restored` comes from a host snapshot after a reattach: it marks the
   * pane but sets no anchor, and carries no shell report.
   */
  | {
      readonly kind: "prompt";
      readonly native?: string;
      readonly cwd?: string;
      readonly restored?: true;
    }
  /**
   * A tagged command start; `command` only when the shell sent it uncut, straight after a tagged
   * prompt (program output can print the same sequence).
   */
  | { readonly kind: "running"; readonly command?: string }
  /** Any command end (tagged or not); it never switches a pane to marked mode. */
  | { readonly kind: "finished" };

/** Reads one marker; `sequence` sees every marker kind in order, tagged or not. */
export function parseSuggestionMark(
  body: string,
  sequence: TerminalShellMarkSequence,
): SuggestionMark | undefined {
  if (body.length > TERMINAL_SHELL_MARK_MAX_BODY) return undefined;
  const [kind = "", ...rest] = body.split(";");
  const params = shellMarkParams(rest);
  const mark = sequence.accept(kind, taggedShellMark(kind, params));
  if (kind === "D") return { kind: "finished" };
  if (kind !== "A" && kind !== "C") return undefined;
  if (params.get("bb") !== "1") return undefined;
  if (kind === "C")
    return mark?.kind === "commandStarted"
      ? { kind: "running", command: mark.command }
      : { kind: "running" };
  const prompt = mark?.kind === "prompt" ? mark : { kind: "prompt" as const };
  if (params.get("restored") !== "1") return prompt;
  const { native: _native, ...withoutReport } = prompt;
  return { ...withoutReport, restored: true };
}

export interface SuggestionMarks extends IDisposable {
  /** A new shell or a reset view: no earlier prompt vouches for the next command start. */
  reset(): void;
}

export function attachSuggestionMarks(
  terminal: Pick<Terminal, "parser">,
  onMark: (mark: SuggestionMark) => void,
): SuggestionMarks {
  const sequence = new TerminalShellMarkSequence();
  const handler = terminal.parser.registerOscHandler(133, (body) => {
    const mark = parseSuggestionMark(body, sequence);
    if (mark) onMark(mark);
    return false;
  });
  return { dispose: () => handler.dispose(), reset: () => sequence.reset() };
}
