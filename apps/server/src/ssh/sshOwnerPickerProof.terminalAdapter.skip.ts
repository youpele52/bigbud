/**
 * Skipped-output notices for an interactive owner terminal.
 *
 * The owner keeps a bounded output ring per pane. When a pane prints faster than its replay
 * polls drain that ring, the owner reports a gap: the oldest retained chunk is newer than the
 * client's cursor. An interactive pane then behaves like a terminal dropping scrollback: it
 * jumps its cursor past the lost chunks, writes one dim notice line and keeps running.
 *
 * @module sshOwnerPickerProof.terminalAdapter.skip
 */

/** At most one visible notice per window; the next notice counts the skips it covers. */
export const SKIP_NOTICE_INTERVAL_MS = 1_000;

/**
 * CAN (0x18) aborts any escape, control or string sequence the lost output left open (VT
 * parsers return to ground), and SGR 0 drops attributes the skipped output can no longer reset.
 */
export const SKIP_RESET = "\x18\x1b[0m";

export function skippedOutputNotice(skips: number): string {
  const times = skips > 1 ? ` ${skips} times` : "";
  return (
    `${SKIP_RESET}\r\n\x1b[2m[bigbud: some output was skipped${times} - the terminal was ` +
    `producing output faster than it could be shown]\x1b[0m\r\n`
  );
}

/**
 * Coalesces skips: every skip gets the invisible reset, and a visible notice when none was
 * written in the last `SKIP_NOTICE_INTERVAL_MS` (it reports every skip since the last one).
 */
export function makeSkippedOutputNotices(now: () => number = Date.now) {
  let lastNoticeAt = Number.NEGATIVE_INFINITY;
  let unannounced = 0;
  return {
    /** The text to insert at this skip point. */
    skip(): string {
      unannounced++;
      const at = now();
      if (at - lastNoticeAt < SKIP_NOTICE_INTERVAL_MS) return SKIP_RESET;
      lastNoticeAt = at;
      const notice = skippedOutputNotice(unannounced);
      unannounced = 0;
      return notice;
    },
  };
}
