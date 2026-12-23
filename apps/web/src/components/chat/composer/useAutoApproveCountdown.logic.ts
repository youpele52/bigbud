const MAX_FALLBACK_DEADLINES = 256;

/** First-sight client deadlines, kept outside React so remounts don't restart a countdown. */
const fallbackDeadlines = new Map<string, number>();

/**
 * The moment the server is expected to auto-approve: the request's own creation time plus its
 * timeout. When that is unusable (unparseable, or the client clock is behind the server so it lies
 * further ahead than the whole timeout) the countdown starts when the client first saw the request.
 */
export function resolveAutoApproveDeadline(input: {
  readonly requestId: string;
  readonly createdAt: string;
  readonly autoApproveAfterMs: number;
  readonly now: number;
}): number {
  const key = `${input.requestId}:${input.autoApproveAfterMs}`;
  const remembered = fallbackDeadlines.get(key);
  if (remembered !== undefined) return remembered;

  const deadlineAt = Date.parse(input.createdAt) + input.autoApproveAfterMs;
  if (Number.isFinite(deadlineAt) && deadlineAt - input.now <= input.autoApproveAfterMs) {
    return deadlineAt;
  }

  if (fallbackDeadlines.size >= MAX_FALLBACK_DEADLINES) {
    const oldestKey = fallbackDeadlines.keys().next().value;
    if (oldestKey !== undefined) fallbackDeadlines.delete(oldestKey);
  }
  const fallbackAt = input.now + input.autoApproveAfterMs;
  fallbackDeadlines.set(key, fallbackAt);
  return fallbackAt;
}

export function secondsUntil(deadlineAt: number, now: number): number {
  return Math.max(0, Math.ceil((deadlineAt - now) / 1000));
}
