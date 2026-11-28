/**
 * Per proxy lease: when an agent-proxy status poll may be skipped while other work holds the
 * owner pipe. A poll is advisory, so it is skipped while the pipe is busy, but never for
 * longer than `maxSkipMs`, so a busy session cannot starve it. A lease's entry goes when the
 * lease is closed, reported closed or fails, and the map is bounded either way.
 *
 * @module sshOwnerPickerProof.client.session.agentStatus
 */

/** Leases remembered at most; the oldest entry is forgotten first. */
export const AGENT_STATUS_MAX_LEASES = 256;

export function makeAgentStatusThrottle(maxSkipMs: number, now: () => number = Date.now) {
  const lastAt = new Map<string, number>();
  return {
    /** Whether this lease's poll may be skipped now (and records the poll when it runs). */
    skip(key: string, busy: boolean): boolean {
      if (!lastAt.has(key)) {
        if (lastAt.size >= AGENT_STATUS_MAX_LEASES) lastAt.delete(lastAt.keys().next().value!);
        lastAt.set(key, now());
      }
      if (busy && now() - lastAt.get(key)! < maxSkipMs) return true;
      lastAt.delete(key);
      lastAt.set(key, now());
      return false;
    },
    /** The lease ended (closed, reported closed, or its status failed): forget it. */
    forget(key: string): void {
      lastAt.delete(key);
    },
    size: () => lastAt.size,
  };
}
