/**
 * Settle `work` before an absolute `deadline` (epoch ms) or reject. On expiry
 * the signal is aborted BEFORE the rejection is observed, so work that checks
 * it never starts another process after the caller has begun cleanup. A late
 * result or failure is ignored.
 */
export async function runBeforeCuaDriverDeadline<T>(
  deadline: number,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => {
        const error = new Error("Computer Use validation did not finish before its deadline.");
        controller.abort(error);
        reject(error);
      },
      Math.max(0, deadline - Date.now()),
    );
  });
  try {
    return await Promise.race([work(controller.signal), expired]);
  } finally {
    if (timer) clearTimeout(timer);
    // Any exit (success, failure or expiry) ends the work's right to start processes.
    if (!controller.signal.aborted) controller.abort(new Error("Computer Use validation ended."));
  }
}
