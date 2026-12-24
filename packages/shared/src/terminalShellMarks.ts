/**
 * Tagged (`bb=1`) bigbud OSC 133 shell markers, read the same way by the server (history capture)
 * and the web (command suggestions). Pure: parameters in, meaning out.
 */

/** A tagged bigbud shell marker, reported for command suggestions. */
export type TerminalShellMark =
  | {
      readonly kind: "prompt";
      /** The shell's own suggestion feature (`none` when it reports none), if sent. */
      readonly native?: string;
      readonly cwd?: string;
    }
  | { readonly kind: "commandStarted"; readonly command: string };

/** OSC bodies longer than this are ignored by every reader, without buffering more. */
export const TERMINAL_SHELL_MARK_MAX_BODY = 4096;

/** C0, DEL and C1 control characters: never part of a stored command, folder or line. */
// oxlint-disable-next-line no-control-regex -- Rejecting control characters is the purpose.
export const TERMINAL_CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f]/u;
const NATIVE_NAME = /^[a-z][a-z0-9-]{0,31}$/;

/** `key=value` parameters by name; a later duplicate never replaces the first. */
export function shellMarkParams(params: readonly string[]): ReadonlyMap<string, string> {
  const byName = new Map<string, string>();
  for (const param of params) {
    const split = param.indexOf("=");
    if (split <= 0) continue;
    const name = param.slice(0, split);
    if (!byName.has(name)) byName.set(name, param.slice(split + 1));
  }
  return byName;
}

/** An uncut, single-line, control-free value, decoded exactly (no collapsing or cutting). */
function exactValue(encoded: string | undefined): string | undefined {
  if (!encoded) return undefined;
  let text: string;
  try {
    text = decodeURIComponent(encoded);
  } catch {
    return undefined;
  }
  return text && !TERMINAL_CONTROL_CHARACTER.test(text) ? text : undefined;
}

/** The suggestion-relevant meaning of a tagged A or C marker, or undefined. */
export function taggedShellMark(
  kind: string,
  params: ReadonlyMap<string, string>,
): TerminalShellMark | undefined {
  if (params.get("bb") !== "1") return undefined;
  if (kind === "A") {
    const native = params.get("native");
    const cwd = params.get("cwd_full") === "1" ? exactValue(params.get("cwd_url")) : undefined;
    return {
      kind: "prompt",
      ...(native && NATIVE_NAME.test(native) ? { native } : {}),
      ...(cwd ? { cwd } : {}),
    };
  }
  if (kind !== "C") return undefined;
  // bash sends the history line beside its first-simple-command `cmdline_url`.
  const command =
    params.get("history_full") === "1"
      ? exactValue(params.get("history_url"))
      : params.get("cmdline_full") === "1"
        ? exactValue(params.get("cmdline_url"))
        : undefined;
  return command ? { kind: "commandStarted", command } : undefined;
}

/**
 * Trusts a tagged command start only straight after a tagged prompt, with no other start or
 * finish since. Program output can print the same escape sequences, and output only runs after
 * a command started; a forged prompt-then-start pair is still possible, so this narrows rather
 * than closes that gap. Feed it every OSC 133 marker kind in order.
 */
export class TerminalShellMarkSequence {
  private prompted = false;

  accept(kind: string, mark: TerminalShellMark | undefined): TerminalShellMark | undefined {
    if (kind === "A") {
      this.prompted = mark?.kind === "prompt";
      return mark;
    }
    if (kind !== "C" && kind !== "D") return undefined;
    const trusted = this.prompted;
    this.prompted = false;
    return kind === "C" && trusted ? mark : undefined;
  }

  /** A new shell or a reset screen: nothing before it counts. */
  reset(): void {
    this.prompted = false;
  }
}
