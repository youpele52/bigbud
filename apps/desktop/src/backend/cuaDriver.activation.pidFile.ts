import * as FS from "node:fs";

/**
 * What the private PID file showed once the validation daemon was reachable.
 * `written`: it names this daemon. `not-observed`: absent so far (the Driver
 * writes it just after binding, so a fast status probe can precede it).
 * `not-requested`: the release does not honour `--pid-file`.
 */
export type CuaDriverPidFileEvidence = "written" | "not-observed" | "not-requested";

/**
 * A PID file naming another process is an ownership mismatch and blocks
 * activation; it is never treated as cosmetic. Empty or non-numeric content
 * is read as still being written (`not-observed`), never as a mismatch.
 * Removal on shutdown is a native qualification check (plan Phase 6).
 */
export function readCuaDriverPidFileEvidence(
  pidFile: string | null,
  childPid: number | undefined,
): CuaDriverPidFileEvidence {
  if (pidFile === null) return "not-requested";
  let contents: string;
  try {
    contents = FS.readFileSync(pidFile, "utf8");
  } catch {
    return "not-observed";
  }
  const recorded = contents.trim();
  // Empty, non-numeric or a prefix of the expected PID: the Driver may still be writing it.
  if (
    !/^[0-9]+$/.test(recorded) ||
    (childPid !== undefined &&
      recorded !== String(childPid) &&
      String(childPid).startsWith(recorded))
  ) {
    return "not-observed";
  }
  if (childPid === undefined || recorded !== String(childPid)) {
    throw new Error("Computer Use validation daemon PID file does not name the probed process.");
  }
  return "written";
}
