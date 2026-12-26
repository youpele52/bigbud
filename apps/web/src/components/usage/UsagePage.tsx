import { UsageIcon } from "./UsageIcon";
import { useMemo, useState } from "react";

import { type ServerUsageRange } from "@bigbud/contracts";

import { usePageTitle } from "~/hooks/usePageTitle";
import { useServerConfig, useServerProviders } from "~/rpc/serverState";
import { Card, CardContent } from "../ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { StandaloneChatPageHeader } from "../standalone/StandaloneChatPageHeader";
import { StandaloneChatPageShell } from "../standalone/StandaloneChatPageShell";
import { StandalonePageContent } from "../standalone/StandalonePageContent";
import { UsageSectionLoader } from "./UsageSectionLoader";
import { UsageBreakdownCard, type UsageBreakdownView } from "./UsageBreakdownCard";
import { UsageDataStatus } from "./UsageDataStatus";
import { UsageDefinitions } from "./UsagePage.definitions";
import { fillUsageTimeline } from "./UsagePage.buckets.logic";
import { applyUsageDisplayLabels } from "./UsagePage.labels";
import { UsageOverviewCard } from "./UsageOverviewCard";
import { enabledSubscriptionLimits } from "./UsageSubscriptionLimits.logic";
import { UsageSubscriptionLimits } from "./UsageSubscriptionLimits";
import { UsageTokenUsageCard } from "./UsageTokenUsageCard";
import { UsageAccountingFooter } from "./UsageAccountingFooter";
import { UsageExternalDataStatus } from "./UsageExternalData";
import { UsageExternalUsageToggle } from "./UsageExternalUsageToggle";
import { useUsagePageSummary } from "./UsagePage.loading";
import { useExternalUsageForRange } from "./UsageExternalData.store";
import { selectUsageDataset } from "./UsageDataset.selection";

const RANGE_OPTIONS: ReadonlyArray<ServerUsageRange> = ["24h", "7d", "30d", "all"];

export function UsagePage() {
  usePageTitle("Usage");

  const serverProviders = useServerProviders();
  const providersLoading = useServerConfig() === null;
  const [range, setRange] = useState<ServerUsageRange>("7d");
  const external = useExternalUsageForRange(range);
  const providerMode = external.enabled;
  const loadInternal = !external.available || (external.initialized && !external.enabled);
  const {
    summary: internalSummary,
    loading: internalLoading,
    error: internalError,
  } = useUsagePageSummary(range, loadInternal);
  const sourceSummary = selectUsageDataset(
    providerMode ? "providers" : "bigbud",
    internalSummary,
    external.summary?.usage ?? null,
  );
  const hasProviderRangeData = providerMode && sourceSummary !== null;
  const loading = providerMode ? external.loading : internalLoading;
  const error = providerMode ? external.error : internalError;
  const [breakdownView, setBreakdownView] = useState<UsageBreakdownView>("trend");
  const subscriptionLimits = enabledSubscriptionLimits(serverProviders);
  const displaySummary = useMemo(
    () => (sourceSummary ? applyUsageDisplayLabels(sourceSummary, serverProviders) : null),
    [serverProviders, sourceSummary],
  );
  const timeline = useMemo(
    () => (displaySummary ? fillUsageTimeline(displaySummary) : []),
    [displaySummary],
  );

  const headerActions = (
    <ToggleGroup
      aria-label="Select usage range"
      size="xs"
      variant="toolbar"
      value={[range]}
      onValueChange={(value) => {
        const nextRange = value[0];
        if (
          nextRange === "24h" ||
          nextRange === "7d" ||
          nextRange === "30d" ||
          nextRange === "all"
        ) {
          setRange(nextRange);
        }
      }}
    >
      {RANGE_OPTIONS.map((option) => (
        <Toggle key={option} aria-label={option} value={option}>
          {formatRangeOptionLabel(option)}
        </Toggle>
      ))}
    </ToggleGroup>
  );

  return (
    <StandaloneChatPageShell
      header={<StandaloneChatPageHeader actions={headerActions} title="Usage" />}
    >
      <StandalonePageContent contentClassName="flex flex-col gap-8">
        {error && !providerMode ? (
          <p role="alert" className="text-sm text-muted-foreground">
            Could not load usage: {error}
            {providerMode
              ? ""
              : internalSummary
                ? " Showing last successful data."
                : " Choose a range to retry."}
          </p>
        ) : null}
        <section aria-label="Overview" className="relative space-y-4">
          <h2>Overview</h2>
          <div className="absolute right-0 top-0">
            <UsageExternalUsageToggle range={range} />
          </div>
          {displaySummary ? <UsageDataStatus summary={displaySummary} /> : null}

          {displaySummary ? (
            <UsageOverviewCard summary={displaySummary} showStreak={!providerMode} />
          ) : loading && !providerMode ? (
            <UsageSectionLoader overview label="Loading usage overview" />
          ) : null}
        </section>

        <section aria-label="Activity" className="space-y-4">
          <h2>Activity</h2>
          {!displaySummary ? (
            loading && !providerMode ? (
              <UsageSectionLoader activity label="Loading usage activity" />
            ) : null
          ) : timeline.length > 0 ? (
            <UsageTokenUsageCard
              key={displaySummary.range}
              summary={displaySummary}
              timeline={timeline}
              showTurnMetrics={!providerMode}
            />
          ) : (
            <Card>
              <CardContent className="p-0">
                <Empty className="min-h-72">
                  <EmptyMedia variant="icon">
                    <UsageIcon className="size-4" />
                  </EmptyMedia>
                  <EmptyHeader>
                    <EmptyTitle>
                      {providerMode
                        ? displaySummary
                          ? "No timestamped local history is available."
                          : "No local history in this range."
                        : "No usage yet."}
                    </EmptyTitle>
                    <EmptyDescription>
                      {providerMode
                        ? displaySummary
                          ? "Aggregate local history totals remain available in the Providers split; no timestamps are invented."
                          : "No supported local history records are available for this range. bigbud ledger data is not substituted."
                        : "Run a few turns and the chart will start filling in."}
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              </CardContent>
            </Card>
          )}
        </section>

        <section aria-label="Providers & models" className="space-y-4">
          <div className="flex items-center justify-between gap-3">
            <h2>Providers &amp; models</h2>
            <ToggleGroup
              aria-label="Select providers and models view"
              size="xs"
              variant="toolbar"
              value={[breakdownView]}
              onValueChange={(value) => {
                const nextView = value[0];
                if (nextView === "trend" || nextView === "split") {
                  setBreakdownView(nextView);
                }
              }}
            >
              <Toggle aria-label="Trend" value="trend">
                Trend
              </Toggle>
              <Toggle aria-label="Split" value="split">
                Split
              </Toggle>
            </ToggleGroup>
          </div>
          <div className="grid gap-4">
            {(["providers", "models"] as const).map((field) => {
              const title = field === "providers" ? "Providers" : "Models";
              return displaySummary ? (
                <UsageBreakdownCard
                  key={field}
                  entries={displaySummary[field]}
                  field={field}
                  range={displaySummary.range}
                  timeline={timeline}
                  title={title}
                  totalTokens={displaySummary.totals.usedTokens}
                  view={breakdownView}
                />
              ) : loading ? (
                <UsageSectionLoader key={field} title={title} label={`Loading usage ${field}`} />
              ) : null;
            })}
          </div>
        </section>
        <UsageSubscriptionLimits visible limits={subscriptionLimits} loading={providersLoading} />
        <UsageExternalDataStatus
          enabled={providerMode}
          summary={external.summary}
          providers={external.providers}
          installedProviders={serverProviders}
          loading={external.loading}
          error={external.error}
          rangeHasData={hasProviderRangeData}
        />
        {displaySummary && !providerMode ? (
          <section className="mt-8 space-y-4 text-xs text-muted-foreground">
            {!providerMode ? <UsageAccountingFooter summary={displaySummary} /> : null}
            <p>
              *Token counts are reported differently by each provider. bigbud normalizes available
              usage fields for comparison, but totals should be treated as directional rather than
              billing-accurate.
            </p>
            {!providerMode ? <UsageDefinitions /> : null}
          </section>
        ) : null}
      </StandalonePageContent>
    </StandaloneChatPageShell>
  );
}

function formatRangeOptionLabel(value: ServerUsageRange) {
  return value === "all" ? "All" : value;
}
