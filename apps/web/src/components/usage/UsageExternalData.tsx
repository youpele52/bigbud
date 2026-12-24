import type { DesktopExternalUsageSummary } from "@bigbud/contracts/server/externalUsage.ts";
import type { ServerProvider } from "@bigbud/contracts/server/server.providers.ts";
import { mergeInstalledExternalProviders } from "./UsageExternalData.providers.logic";

const PROVIDER_NAMES: Record<DesktopExternalUsageSummary["providers"][number]["provider"], string> =
  {
    antigravity: "Antigravity",
    claude: "Claude Code",
    cliProxy: "CLIProxyAPI",
    codex: "Codex",
    copilot: "Copilot",
    cursor: "Grok Build",
    devin: "Devin",
    muse: "Muse",
    opencode: "OpenCode",
    pi: "Pi",
    ohMyPi: "oh-my-pi",
  };

export function UsageExternalDataStatus({
  enabled,
  summary,
  providers,
  installedProviders,
  loading,
  error,
  rangeHasData,
}: {
  readonly enabled: boolean;
  readonly summary: DesktopExternalUsageSummary | null;
  readonly providers: ReadonlyArray<DesktopExternalUsageSummary["providers"][number]>;
  readonly installedProviders: ReadonlyArray<ServerProvider>;
  readonly loading: boolean;
  readonly error: string | null;
  readonly rangeHasData: boolean;
}) {
  if (!enabled) return null;
  if (error) {
    return (
      <p role="alert" className="text-xs text-destructive">
        Local history could not be loaded: {error}
        {summary
          ? " Showing the last successful local result."
          : " No bigbud usage is substituted."}
      </p>
    );
  }
  if (loading && !summary) {
    return (
      <p role="status" className="text-xs text-muted-foreground">
        Loading local history…
      </p>
    );
  }
  if (!summary) {
    return (
      <p role="status" className="text-xs text-muted-foreground">
        Local history is unavailable; no bigbud data is substituted.
      </p>
    );
  }

  const coverage = mergeInstalledExternalProviders(providers, installedProviders);
  return (
    <footer
      aria-label="Provider usage coverage"
      className="space-y-1 text-xs text-muted-foreground"
    >
      <p role="status">
        {summary.scanComplete === false
          ? `Scanning local history in bounded batches; current totals are staged.`
          : rangeHasData
            ? "Tokens are shown as reported. Providers count them differently."
            : "No local token total is available for this period."}
      </p>
      <details>
        <summary className="w-fit cursor-pointer">Coverage details</summary>
        <p className="mt-1">
          Reported totals take precedence. Without a total, only non-overlapping counters are added.
          Tokens without a reliable breakdown appear as Unsplit usage.
        </p>
        <ul className="mt-1 space-y-1">
          {coverage.map((source) => (
            <li key={source.provider}>
              {PROVIDER_NAMES[source.provider]}: {source.detail}
              {source.uncombinedCounters?.length ? (
                <span className="block">
                  Observed counters, not added together:{" "}
                  {source.uncombinedCounters
                    .map(({ field, value }) => `${field}: ${value.toLocaleString()}`)
                    .join(", ")}
                  .
                </span>
              ) : null}
            </li>
          ))}
        </ul>
        {summary.usage.range !== "all" && providers.some((p) => p.granularity === "aggregate") ? (
          <p>Choose All to include session totals without dated usage.</p>
        ) : null}
      </details>
    </footer>
  );
}
