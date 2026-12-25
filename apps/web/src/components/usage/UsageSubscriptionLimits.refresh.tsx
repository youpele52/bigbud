import { PROVIDER_DISPLAY_NAMES } from "@bigbud/contracts/constants/provider.constant.ts";
import { ServerRefreshUsageLimitsResult } from "@bigbud/contracts/server/rpc.usage.ts";
import type { SubscriptionRefreshOutcome } from "@bigbud/contracts/server/usageLimits.ts";
import { Schema } from "effect";
import { useEffect, useRef, useState } from "react";
import { ensureNativeApi } from "../../rpc/nativeApi";
import { useWsConnectionStatus } from "../../rpc/wsConnectionState";
import { RefreshIconButton } from "../ui/RefreshIconButton";
import { watchUsageVisibility } from "./UsageSummary.polling";
import { createSubscriptionRefreshCoordinator } from "./UsageSubscriptionLimits.polling";

const isRefreshResult = Schema.is(ServerRefreshUsageLimitsResult);
const subscriptionRefresh = createSubscriptionRefreshCoordinator(async () => {
  const result = await ensureNativeApi().server.refreshUsageLimits();
  if (!isRefreshResult(result)) throw new Error("No subscription refresh outcomes returned.");
  return result;
});

const outcomeLabels: Record<Exclude<SubscriptionRefreshOutcome["status"], "fresh">, string> = {
  cached: "Cached values",
  unavailable: "Allowance unavailable",
  failed: "Refresh failed",
  skipped: "Not refreshed",
  "timed-out": "Refresh timed out",
};

export function useSubscriptionLimitsRefresh(visible: boolean, mode: "poll" | "once" = "poll") {
  const { phase, connectedAt } = useWsConnectionStatus();

  const requestedOnOpen = useRef(false);
  useEffect(() => {
    if (!visible) {
      requestedOnOpen.current = false;
      return;
    }
    if (phase !== "connected") return;
    let unwatch: (() => void) | undefined;
    return watchUsageVisibility((active) => {
      if (!active) {
        unwatch?.();
        unwatch = undefined;
      } else if (mode === "poll") {
        unwatch ??= subscriptionRefresh.watch();
      } else if (!requestedOnOpen.current) {
        // A mini opening gets one read, even across focus changes or reconnects.
        requestedOnOpen.current = true;
        unwatch = subscriptionRefresh.watch("once");
      }
    });
  }, [visible, mode, phase, connectedAt]);
  const refreshing = useRef(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [failed, setFailed] = useState(false);
  const [outcomes, setOutcomes] = useState<ReadonlyArray<SubscriptionRefreshOutcome>>();

  async function refresh() {
    if (refreshing.current) return;
    refreshing.current = true;
    setIsRefreshing(true);
    setFailed(false);
    setOutcomes(undefined);
    try {
      setOutcomes((await subscriptionRefresh.refresh()).outcomes);
    } catch (error) {
      console.warn("Failed to refresh subscription limits", error);
      setFailed(true);
    } finally {
      refreshing.current = false;
      setIsRefreshing(false);
    }
  }

  const notices = outcomes?.flatMap(({ provider, status }) =>
    status === "fresh" ? [] : [{ provider, label: outcomeLabels[status] }],
  );
  const hasResults = Boolean(notices?.length || outcomes?.length === 0);

  return {
    refresh,
    isRefreshing,
    button: (
      <RefreshIconButton
        label="Refresh subscription limits"
        busy={isRefreshing}
        onClick={() => void refresh()}
      />
    ),
    error: failed ? (
      <p role="alert" className="text-xs text-destructive">
        Couldn’t refresh limits. Try again.
      </p>
    ) : null,
    results: (
      <div role="status" className={hasResults ? "pt-3 text-xs text-muted-foreground" : undefined}>
        {notices?.length ? (
          <ul aria-label="Subscription refresh results" className="flex flex-wrap gap-x-3 gap-y-1">
            {notices.map(({ provider, label }) => (
              <li key={provider} className="text-warning">
                {PROVIDER_DISPLAY_NAMES[provider]}: {label}
              </li>
            ))}
          </ul>
        ) : outcomes?.length === 0 ? (
          "No enabled subscription readers."
        ) : null}
      </div>
    ),
  };
}
