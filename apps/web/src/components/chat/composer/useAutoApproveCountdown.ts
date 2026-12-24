import { useEffect, useState } from "react";

import { resolveAutoApproveDeadline, secondsUntil } from "./useAutoApproveCountdown.logic";

interface AutoApproveCountdownInput {
  readonly requestId: string;
  readonly createdAt: string;
  readonly autoApproveAfterMs: number | undefined;
}

function readCountdown({ requestId, createdAt, autoApproveAfterMs }: AutoApproveCountdownInput) {
  if (autoApproveAfterMs === undefined) return null;
  const now = Date.now();
  const deadlineAt = resolveAutoApproveDeadline({
    requestId,
    createdAt,
    autoApproveAfterMs,
    now,
  });
  return { requestId, seconds: secondsUntil(deadlineAt, now) };
}

/** Whole seconds until the request auto-approves, or null when it never does. */
export function useAutoApproveCountdown({
  requestId,
  createdAt,
  autoApproveAfterMs,
}: AutoApproveCountdownInput): number | null {
  const [countdown, setCountdown] = useState(() =>
    readCountdown({ requestId, createdAt, autoApproveAfterMs }),
  );

  useEffect(() => {
    let interval: number | undefined;
    const update = () => {
      const next = readCountdown({ requestId, createdAt, autoApproveAfterMs });
      setCountdown(next);
      if (!next || next.seconds === 0) window.clearInterval(interval);
    };
    interval = window.setInterval(update, 1_000);
    update();
    return () => window.clearInterval(interval);
  }, [autoApproveAfterMs, createdAt, requestId]);

  if (autoApproveAfterMs === undefined || countdown?.requestId !== requestId) return null;
  return countdown.seconds;
}
