import type { ServerProviderUsageLimits } from "@bigbud/contracts/server/usageLimits.ts";
import { Card, CardContent } from "../ui/card";
import { UsageSubscriptionProviderLimits } from "./UsageSubscriptionLimits.provider";
import { SUBSCRIPTION_PROVIDER_LABELS } from "./UsageSubscriptionLimits.logic";
import { CenteredStatus } from "../common/CenteredStatus";
import { useSubscriptionLimitsRefresh } from "./UsageSubscriptionLimits.refresh";
import { UsageSubscriptionLowAllowance } from "./UsageSubscriptionLimits.lowAllowance";
import { BigbudLoader } from "../layout/BigbudLoader";

export function UsageSubscriptionLimits({
  limits,
  compact = false,
  loading = false,
  visible = false,
}: {
  readonly limits: ReadonlyArray<ServerProviderUsageLimits | undefined>;
  readonly compact?: boolean;
  readonly loading?: boolean;
  readonly visible?: boolean;
}) {
  const refresh = useSubscriptionLimitsRefresh(visible);
  const supportedLimits = limits
    .filter(
      (limit): limit is ServerProviderUsageLimits =>
        limit !== undefined && limit.status !== "unavailable",
    )
    .toSorted((left, right) =>
      SUBSCRIPTION_PROVIDER_LABELS[left.source].localeCompare(
        SUBSCRIPTION_PROVIDER_LABELS[right.source],
      ),
    );
  return (
    <section aria-label="Subscription limits" className="space-y-4">
      <div className="space-y-1">
        <h2 className={compact ? "text-sm font-semibold" : undefined}>Subscription limits</h2>
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">
            {compact ? "Remaining allowance · provider-defined windows" : "Remaining allowance"}
          </p>
          {refresh.button}
        </div>
        {refresh.error}
      </div>
      <UsageSubscriptionLowAllowance limits={supportedLimits} />
      {supportedLimits.length === 0 ? (
        <div>
          {loading ? (
            <Card className="overflow-hidden">
              <BigbudLoader className="h-auto min-h-40" label="Loading subscription limits" />
            </Card>
          ) : (
            <CenteredStatus>Subscription limits unavailable for enabled providers.</CenteredStatus>
          )}
          {refresh.results}
        </div>
      ) : (
        <Card>
          <CardContent className={compact ? "p-3" : undefined}>
            <div className="divide-y divide-border">
              {supportedLimits.map((limit) => (
                <UsageSubscriptionProviderLimits
                  key={limit.source}
                  limits={limit}
                  compact={compact}
                />
              ))}
            </div>
            {refresh.results}
          </CardContent>
        </Card>
      )}
    </section>
  );
}
