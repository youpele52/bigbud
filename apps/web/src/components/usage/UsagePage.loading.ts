import type { ServerUsageRange, ServerUsageSummaryResult } from "@bigbud/contracts/server/usage.ts";
import { useEffect, useState } from "react";

import { retryTransportRecoveryOperation } from "~/logic/orchestration/transport-retry.logic";
import { readNativeApi } from "~/rpc/nativeApi";
import { createUsageSummaryPoller, watchUsageVisibility } from "./UsageSummary.polling";
import { toastManager } from "../ui/toast";

/** Refresh in place and ignore completions belonging to an obsolete range or unmounted page. */
export function useUsagePageSummary(range: ServerUsageRange, enabled = true) {
  const api = readNativeApi();
  const [summary, setSummary] = useState<ServerUsageSummaryResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!api || !enabled) {
      setSummary(null);
      setLoading(false);
      setError(null);
      return;
    }
    const poller = createUsageSummaryPoller({
      fetchSummary: (isCurrent) =>
        retryTransportRecoveryOperation(() => api.server.getUsageSummary({ range }), {
          maxRetries: 2,
          shouldAbort: () => !isCurrent(),
        }),
      onStart: () => {
        setLoading(true);
        setError(null);
      },
      onSuccess: (next) => {
        setSummary(next);
        setLoading(false);
      },
      onError: (cause) => {
        setLoading(false);
        const description = cause instanceof Error ? cause.message : "An error occurred.";
        setError(description);
        toastManager.add({ type: "error", title: "Failed to load usage", description });
      },
    });
    return watchUsageVisibility(poller.setEnabled);
  }, [api, enabled, range]);

  return api
    ? { summary, loading, error }
    : { summary, loading: false, error: "Usage connection unavailable." };
}
