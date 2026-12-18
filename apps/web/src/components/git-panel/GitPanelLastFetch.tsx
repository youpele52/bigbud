import type { GitStatusResult } from "@bigbud/contracts";
import { useEffect, useState } from "react";
import { formatRelativeTimeLabel } from "~/utils/timestamp/timestamp.utils";

/** Times are reported only for fetches whose success the server observed. */
export function useFetchPresentation(
  status: GitStatusResult | null,
  fetching: boolean,
  failedAt: number | null,
) {
  const lastFetchAt = status?.lastFetchAt;
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!lastFetchAt) return;
    const interval = window.setInterval(() => setTick((tick) => tick + 1), 10_000);
    return () => window.clearInterval(interval);
  }, [lastFetchAt]);
  const timestamp = lastFetchAt ? Date.parse(lastFetchAt) : NaN;
  const relative =
    lastFetchAt && Number.isFinite(timestamp) ? formatRelativeTimeLabel(lastFetchAt) : null;
  const fallback = relative ? `Last fetch ${relative}` : null;
  if (!status?.isRepo || !status.hasOriginRemote) return { tone: "normal", caption: fallback };
  if (fetching) return { tone: "working", caption: "Checking remote" };
  if (failedAt != null && !(timestamp > failedAt))
    return { tone: "failed", caption: "Fetch failed" };
  if (status.aheadCount || status.behindCount || !status.branch || !status.hasUpstream) {
    return { tone: "normal", caption: fallback };
  }
  if (!relative) return { tone: "normal", caption: "Last fetch unknown" };
  // Background refresh is best-effort. Don't keep an old successful observation highlighted as current.
  const age = Date.now() - timestamp;
  if (age < 0 || age >= 60_000) return { tone: "normal", caption: fallback };
  return {
    tone: "synced",
    caption: `Up to date · ${relative === "just now" ? relative : `${relative} ago`}`,
  };
}
