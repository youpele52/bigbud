import type { ServerProviderUsageLimits } from "@bigbud/contracts/server/usageLimits.ts";
import { useNavigate } from "@tanstack/react-router";
import { ArrowRightIcon, LoaderIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { useTimestampFormat } from "~/hooks/useTimestampFormat";
import { useServerConfig, useServerProviders } from "~/rpc/serverState";
import { getTimestampFormatOptions } from "~/utils/timestamp/timestamp.utils";
import { MenuItem, MenuSeparator } from "../ui/menu";
import { useSidebar } from "../ui/sidebar";
import {
  enabledSubscriptionLimits,
  sortedSubscriptionLimits,
  SUBSCRIPTION_PROVIDER_LABELS,
} from "../usage/UsageSubscriptionLimits.logic";
import { UsageSubscriptionLimitProgress } from "../usage/UsageSubscriptionLimits.progress";
import { useSubscriptionLimitsRefresh } from "../usage/UsageSubscriptionLimits.refresh";
import { createSubscriptionTimestampFormatter } from "../usage/UsageSubscriptionLimits.timestamp";

function shortWindowLabel(label: string) {
  return label.replace(/ limit$/i, "");
}

function resetSummary(resetAt: string, now: number, shortDate: Intl.DateTimeFormat) {
  const time = Date.parse(resetAt);
  const minutes = Math.floor((time - now) / 60_000);
  if (minutes >= 24 * 60) return `resets ${shortDate.format(time)}`;
  if (minutes < 1) return "resets in <1m";
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return `resets in ${[hours && `${hours}h`, rest && `${rest}m`].filter(Boolean).join(" ")}`;
}

function ProviderAllowance({
  limit,
  now,
  shortDate,
  exactDate,
}: {
  readonly limit: ServerProviderUsageLimits;
  readonly now: number;
  readonly shortDate: Intl.DateTimeFormat;
  readonly exactDate: (value: string) => string;
}) {
  const name = SUBSCRIPTION_PROVIDER_LABELS[limit.source];
  const plan = limit.subscriptionType
    ?.replace(/ subscription$/i, "")
    .replace(/^(Claude|ChatGPT|Codex|Grok Build|OpenCode Go|Muse Code) /i, "");
  const windows = limit.status === "available" || limit.status === "stale" ? limit.windows : [];
  let next: (typeof windows)[number] | undefined;
  for (const window of windows) {
    if (!window.resetAt) continue;
    const time = Date.parse(window.resetAt);
    if (time > now && (!next?.resetAt || time < Date.parse(next.resetAt))) next = window;
  }

  return (
    <section aria-label={`${name} subscription limits`} className="space-y-1.5 px-2 py-2.5 text-xs">
      <div className="flex items-baseline gap-2">
        <span className="shrink-0 text-sm font-semibold">{name}</span>
        {limit.status === "stale" ? <span className="text-warning">Stale</span> : null}
        {plan ? (
          <span
            className="ml-auto truncate capitalize text-muted-foreground"
            title={limit.subscriptionType}
          >
            {plan}
          </span>
        ) : null}
      </div>
      {windows.length === 0 ? (
        <p className="text-muted-foreground" title={limit.message}>
          {limit.status === "pending" ? "Checking limits…" : "Allowance unavailable"}
        </p>
      ) : null}
      {windows.map((window) => (
        <UsageSubscriptionLimitProgress
          inline
          key={window.id}
          label={shortWindowLabel(window.label)}
          utilization={window.utilization}
          resetLabel={window.resetAt ? exactDate(window.resetAt) : undefined}
        />
      ))}
      {next?.resetAt ? (
        <p
          className="truncate text-muted-foreground first-letter:uppercase"
          title={exactDate(next.resetAt)}
        >
          {windows.length > 1 ? `${shortWindowLabel(next.label)} ` : null}
          {resetSummary(next.resetAt, now, shortDate)}
        </p>
      ) : null}
    </section>
  );
}

export function SidebarHelpSubscriptionLimits() {
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebar();
  const limits = sortedSubscriptionLimits(enabledSubscriptionLimits(useServerProviders()));
  const loading = useServerConfig() === null;
  const refresh = useSubscriptionLimitsRefresh(true, "once");
  const timestampFormat = useTimestampFormat();
  const exactDate = createSubscriptionTimestampFormatter(timestampFormat);
  const shortDate = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    ...getTimestampFormatOptions(timestampFormat, false),
  });
  const [now, setNow] = useState(Date.now);
  // Tick only while mounted, at the next visible countdown change or reset.
  let delay = Infinity;
  for (const limit of limits) {
    for (const window of limit.windows) {
      if (!window.resetAt) continue;
      const remaining = Date.parse(window.resetAt) - now;
      if (remaining > 0) delay = Math.min(delay, (remaining % 60_000) + 1);
    }
  }
  useEffect(() => {
    if (!Number.isFinite(delay)) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, now + delay - Date.now()));
    return () => clearTimeout(timer);
  }, [delay, now]);

  return (
    <>
      <div className="px-2 py-1">
        <div className="flex items-center justify-between gap-2 text-sm font-semibold">
          Remaining allowance
          <MenuItem
            aria-label="Refresh subscription limits"
            title="Refresh subscription limits"
            aria-busy={refresh.isRefreshing}
            disabled={refresh.isRefreshing}
            closeOnClick={false}
            onClick={() => void refresh.refresh()}
            className="size-6 justify-center p-0 text-muted-foreground"
          >
            {refresh.isRefreshing ? (
              <LoaderIcon className="size-3 animate-spin" />
            ) : (
              <RefreshCwIcon className="size-3" />
            )}
          </MenuItem>
        </div>
        {refresh.error}
        {refresh.results}
      </div>
      <MenuSeparator />
      <div className="divide-y divide-border">
        {limits.length === 0 ? (
          <p className="px-2 py-2 text-xs text-muted-foreground">
            {loading
              ? "Loading subscription limits…"
              : "Subscription limits unavailable for enabled providers."}
          </p>
        ) : null}
        {limits.map((limit) => (
          <ProviderAllowance
            key={limit.source}
            limit={limit}
            now={now}
            exactDate={exactDate}
            shortDate={shortDate}
          />
        ))}
      </div>
      <MenuSeparator />
      <MenuItem
        className="min-h-7 justify-between py-1 text-xs sm:text-xs"
        onClick={() => {
          void navigate({ to: "/usage" });
          if (isMobile) setOpenMobile(false);
        }}
      >
        View full usage
        <ArrowRightIcon className="size-3.5 text-muted-foreground" />
      </MenuItem>
    </>
  );
}
