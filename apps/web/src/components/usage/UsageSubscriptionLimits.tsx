import type { ServerProviderUsageLimits } from "@bigbud/contracts/server/usageLimits.ts";
import { Card, CardContent } from "../ui/card";
import { UsageSubscriptionProviderLimits } from "./UsageSubscriptionLimits.provider";
import { sortedSubscriptionLimits } from "./UsageSubscriptionLimits.logic";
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
  const supportedLimits = sortedSubscriptionLimits(limits).filter(
    (limit) => limit.status !== "unavailable",
  );
  return (
    <section aria-label="Subscription limits" className="space-y-4">
      <div className="space-y-1">
        <h2 className={compact ? "text-sm font-semibold" : undefined}>Subscription limits</h2>
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">Remaining allowance</p>
          {refresh.button}
        </div>
        {refresh.error}
      </div>
      <UsageSubscriptionLowAllowance limits={supportedLimits} />
      {supportedLimits.length === 0 ? (
        <div>
          {loading ? (
            <BigbudLoader className="h-auto min-h-40" label="Loading subscription limits" />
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
