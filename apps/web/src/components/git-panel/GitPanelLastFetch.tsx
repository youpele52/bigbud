import { useEffect, useState } from "react";
import { formatRelativeTimeLabel } from "~/utils/timestamp/timestamp.utils";

/** Times are reported only for fetches whose success the server observed. */
export function GitPanelLastFetch({ lastFetchAt }: { lastFetchAt: string | null | undefined }) {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!lastFetchAt) return;
    const interval = window.setInterval(() => setTick((tick) => tick + 1), 10_000);
    return () => window.clearInterval(interval);
  }, [lastFetchAt]);
  const valid = lastFetchAt && Number.isFinite(Date.parse(lastFetchAt));
  const relative = valid ? formatRelativeTimeLabel(lastFetchAt) : null;
  if (!relative) return null;
  return (
    <span
      className="text-[11px] text-muted-foreground/80"
      title="Fetches observed by this server; external fetches may not be included."
    >
      {`Last fetch ${relative}`}
    </span>
  );
}
