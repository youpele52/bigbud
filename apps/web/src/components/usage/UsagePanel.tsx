import { Link } from "@tanstack/react-router";
import { ArrowRightIcon } from "lucide-react";

import { useServerConfig, useServerProviders } from "~/rpc/serverState";
import { cn } from "~/lib/utils";
import { UsageSectionLoader } from "./UsageSectionLoader";
import {
  STANDALONE_PAGE_SCROLL_CLASS,
  STANDALONE_PAGE_WIDTH_CLASS,
} from "../standalone/StandalonePageContent";
import { UsageDataStatus } from "./UsageDataStatus";
import { applyUsageDisplayLabels } from "./UsagePage.labels";
import { UsageOverviewCard } from "./UsageOverviewCard";
import { UsageSubscriptionLimits } from "./UsageSubscriptionLimits";
import { useUsagePanelSummary } from "./useUsagePanelSummary";
import { CenteredStatus } from "../common/CenteredStatus";
import { UsageAccountingFooter } from "./UsageAccountingFooter";
import { UsageExternalDataStatus } from "./UsageExternalData";
import { UsageExternalUsageToggle } from "./UsageExternalUsageToggle";
import { useExternalUsageForRange } from "./UsageExternalData.store";
import { selectUsageDataset } from "./UsageDataset.selection";

export function UsagePanel({ visible }: { visible: boolean }) {
  const providers = useServerProviders();
  const providersLoading = useServerConfig() === null;
  const external = useExternalUsageForRange("24h", visible);
  const providerMode = external.enabled;
  const loadInternal =
    visible && (!external.available || (external.initialized && !external.enabled));
  const {
    summary: internalSummary,
    loading: internalLoading,
    error: internalError,
  } = useUsagePanelSummary(visible, loadInternal);
  const sourceSummary = selectUsageDataset(
    providerMode ? "providers" : "bigbud",
    internalSummary,
    external.summary?.usage ?? null,
  );
  const hasProviderRangeData = providerMode && sourceSummary !== null;
  const loading = providerMode ? external.loading : internalLoading;
  const error = providerMode ? external.error : internalError;
  const displaySummary = sourceSummary ? applyUsageDisplayLabels(sourceSummary, providers) : null;

  return (
    <div className={STANDALONE_PAGE_SCROLL_CLASS}>
      <div className={cn("@container relative space-y-4 p-4 text-sm", STANDALONE_PAGE_WIDTH_CLASS)}>
        <h2 className="text-sm font-semibold">Usage</h2>
        <div className="absolute right-4 top-4">
          <UsageExternalUsageToggle range="24h" visible={visible} />
        </div>
        <section aria-label="Usage overview" className="space-y-3">
          <div>
            <h3 className="text-sm font-medium">
              {providerMode ? "24-hour local history" : "24-hour overview"}
            </h3>
          </div>
          {!providerMode && error ? (
            <CenteredStatus className="text-xs text-amber-600 dark:text-amber-400">
              {error}
              {internalSummary ? " Showing last successful data; values may be out of date." : ""}
            </CenteredStatus>
          ) : null}

          {loading && displaySummary ? (
            <CenteredStatus loading className="text-xs text-muted-foreground">
              Refreshing usage
            </CenteredStatus>
          ) : null}
          {displaySummary ? (
            <>
              <UsageDataStatus summary={displaySummary} />
              <UsageOverviewCard summary={displaySummary} showStreak={!providerMode} />
            </>
          ) : loading && !providerMode ? (
            <UsageSectionLoader overview label="Loading usage overview" />
          ) : null}
        </section>
        <UsageSubscriptionLimits
          compact
          visible={visible}
          loading={providersLoading}
          limits={providers
            .filter((provider) => provider.enabled)
            .map((provider) => provider.usageLimits)}
        />
        <Link
          to="/usage"
          className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline"
        >
          View full usage <ArrowRightIcon className="size-3.5" />
        </Link>
        <UsageExternalDataStatus
          enabled={providerMode}
          summary={external.summary}
          providers={external.providers}
          installedProviders={providers}
          loading={external.loading}
          error={external.error}
          rangeHasData={hasProviderRangeData}
        />
        {displaySummary && !providerMode ? (
          <UsageAccountingFooter summary={displaySummary} />
        ) : null}
      </div>
    </div>
  );
}
