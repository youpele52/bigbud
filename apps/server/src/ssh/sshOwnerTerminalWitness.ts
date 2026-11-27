/**
 * Strips the owner's login-PTY launch witness from terminal output.
 *
 * A production login shell's wrapper prints `BIGBUD_SSH_OWNER_LOGIN_PTY_READY <pid>` on
 * its own line before it `exec`s the user's shell (`owner_terminal/witness.rs`). The
 * owner keeps it in its output ring because it reads the shell PID from there, so every
 * replay from the start of a lease carries it. It is a launch witness, never user output:
 * this filter removes exactly the first such line, at a line start, within the first
 * `WITNESS_SCAN_LIMIT` characters, even when the line is split across chunks. Everything
 * else passes through unchanged and in order; once the witness is gone (or the scan limit
 * passes) the filter is a no-op.
 *
 * @module sshOwnerTerminalWitness
 */

export const LOGIN_PTY_WITNESS = "BIGBUD_SSH_OWNER_LOGIN_PTY_READY";
const PREFIX = `${LOGIN_PTY_WITNESS} `;
/** The owner accepts at most 10 PID digits; `\r` from the PTY's ONLCR may precede `\n`. */
const WITNESS_LINE = /^BIGBUD_SSH_OWNER_LOGIN_PTY_READY \d{1,10}\r*\n$/u;
const WITNESS_TAIL = /^\d{0,10}\r*$/u;
/** The wrapper prints the witness before the shell starts: a small prefix suffices. */
export const WITNESS_SCAN_LIMIT = 64 * 1024;

/** Whether `partial` (no newline yet) could still become the witness line. */
const couldBeWitness = (partial: string) =>
  partial.length <= PREFIX.length
    ? PREFIX.startsWith(partial)
    : partial.startsWith(PREFIX) && WITNESS_TAIL.test(partial.slice(PREFIX.length));

export interface TerminalWitnessFilter {
  /** The text to show for this decoded chunk (possibly empty while a witness prefix is held). */
  push(text: string): string;
  /** Releases any held text at the end of the stream. */
  flush(): string;
}

export function makeTerminalWitnessFilter(): TerminalWitnessFilter {
  let done = false;
  let held = "";
  let atLineStart = true;
  let scanned = 0;
  return {
    push(text) {
      if (done) return text;
      let buffer = held + text;
      held = "";
      let out = "";
      while (buffer.length > 0) {
        const newline = buffer.indexOf("\n");
        if (newline < 0) {
          if (atLineStart && couldBeWitness(buffer)) {
            held = buffer;
            return out;
          }
          out += buffer;
          scanned += buffer.length;
          atLineStart = false;
          break;
        }
        const line = buffer.slice(0, newline + 1);
        buffer = buffer.slice(newline + 1);
        if (atLineStart && WITNESS_LINE.test(line)) {
          done = true;
          return out + buffer;
        }
        out += line;
        scanned += line.length;
        atLineStart = true;
      }
      if (scanned >= WITNESS_SCAN_LIMIT) done = true;
      return out;
    },
    flush() {
      done = true;
      const rest = held;
      held = "";
      return rest;
    },
  };
}
