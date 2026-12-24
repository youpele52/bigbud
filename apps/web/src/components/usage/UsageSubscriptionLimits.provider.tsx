import type { ServerProviderUsageLimits } from "@bigbud/contracts/server/usageLimits.ts";
import { useTimestampFormat } from "~/hooks/useTimestampFormat";
import { StatusBanner } from "../common/StatusBanner";
import { BigbudLoader } from "../layout/BigbudLoader";
import {
  extraUsageUtilization,
  formatExtraUsageRemaining,
  SUBSCRIPTION_PROVIDER_LABELS,
} from "./UsageSubscriptionLimits.logic";
import { UsageSubscriptionLimitProgress } from "./UsageSubscriptionLimits.progress";
import { UsageSubscriptionManualResets } from "./UsageSubscriptionLimits.resets";
import { createSubscriptionTimestampFormatter } from "./UsageSubscriptionLimits.timestamp";

export function UsageSubscriptionProviderLimits({
  limits,
  compact = false,
}: {
  readonly limits: ServerProviderUsageLimits;
  readonly compact?: boolean;
}) {
  const formatTimestamp = createSubscriptionTimestampFormatter(useTimestampFormat());
  const hasRetainedLimits = limits.status === "available" || limits.status === "stale";
  const title = `${SUBSCRIPTION_PROVIDER_LABELS[limits.source]} subscription limits`;
  const extraUtilization = limits.extraUsage ? extraUsageUtilization(limits.extraUsage) : undefined;

  const lastUpdated = limits.status === "available" ? limits.lastSuccessfulAt : undefined;
  const showCursorNote = limits.source === "cursor-dashboard";

  return (
    <section aria-label={title} className="space-y-3 py-5 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3>{SUBSCRIPTION_PROVIDER_LABELS[limits.source]}</h3>
        {limits.subscriptionType ? (
          <span className="text-xs capitalize text-muted-foreground">
            {limits.subscriptionType} subscription
          </span>
        ) : null}
      </div>
      {limits.status === "stale" ? (
        <StatusBanner
          dismissalKey={["subscription-limits", limits.source, "stale"]}
          dismissLabel={`Dismiss ${SUBSCRIPTION_PROVIDER_LABELS[limits.source]} stale subscription limits warning`}
          variant="warning"
          title="Subscription limits may be out of date"
          description={
            <>
              Showing the last successful values
              {limits.lastSuccessfulAt ? ` from ${formatTimestamp(limits.lastSuccessfulAt)}` : ""}.
            </>
          }
        />
      ) : null}
      {limits.status === "error" ? (
        <StatusBanner
          dismissalKey={["subscription-limits", limits.source, "error"]}
          dismissLabel={`Dismiss ${SUBSCRIPTION_PROVIDER_LABELS[limits.source]} subscription limits error`}
          variant="error"
          title={`Couldn't load ${title}`}
          description={limits.message ?? `${title} could not be refreshed.`}
        />
      ) : null}
      {limits.status === "pending" ? (
        <BigbudLoader className="h-auto min-h-40 rounded-lg" label={`Checking ${title}`} />
      ) : null}
      {hasRetainedLimits ? (
        <div
          className={compact ? "grid gap-4 @min-[640px]:grid-cols-2" : "grid gap-4 sm:grid-cols-2"}
        >
          {limits.windows.map((window) => (
            <UsageSubscriptionLimitProgress
              key={window.id}
              label={window.label}
              utilization={window.utilization}
              resetLabel={window.resetAt ? formatTimestamp(window.resetAt) : undefined}
            />
          ))}
          {limits.extraUsage ? (
            extraUtilization !== undefined ? (
              <UsageSubscriptionLimitProgress
                label="Extra usage"
                utilization={extraUtilization}
                description={formatExtraUsageRemaining(limits.extraUsage)}
              />
            ) : (
              <div className="space-y-1 text-sm">
                <div className="font-medium text-foreground">Extra usage</div>
                <div className="text-xs text-muted-foreground">
                  {formatExtraUsageRemaining(limits.extraUsage)}
                </div>
              </div>
            )
          ) : null}
        </div>
      ) : null}
      {hasRetainedLimits && limits.manualResets ? (
        <UsageSubscriptionManualResets
          resets={limits.manualResets}
          formatTimestamp={formatTimestamp}
        />
      ) : null}
      {showCursorNote || lastUpdated ? (
        <div className="space-y-1 pt-1 text-xs text-muted-foreground">
          {showCursorNote ? <p>Uses the account signed in to Cursor desktop.</p> : null}
          {lastUpdated ? <p>Last successful update: {formatTimestamp(lastUpdated)}</p> : null}
        </div>
      ) : null}
    </section>
  );
}
