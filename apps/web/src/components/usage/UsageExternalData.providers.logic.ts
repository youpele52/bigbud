import type { DesktopExternalUsageProviderSummary } from "@bigbud/contracts/server/externalUsage.ts";
import type { ServerProvider } from "@bigbud/contracts/server/server.providers.ts";

const PROVIDER_MAPPING = {
  claudeAgent: "claude",
  cliProxy: "cliProxy",
  codex: "codex",
  copilot: "copilot",
  cursor: "cursor",
  devin: "devin",
  muse: "muse",
  opencode: "opencode",
  opencodeV2: "opencode",
  pi: "pi",
} as const satisfies Record<
  ServerProvider["provider"],
  DesktopExternalUsageProviderSummary["provider"]
>;

const SUPPORTED_LOCAL_USAGE_PROVIDERS = new Set<DesktopExternalUsageProviderSummary["provider"]>([
  "claude",
  "codex",
  "copilot",
  "cursor",
  "muse",
  "opencode",
  "pi",
]);

const PROVIDER_COVERAGE_DETAILS: Partial<
  Record<DesktopExternalUsageProviderSummary["provider"], string>
> = {
  codex: "Stable response-ledger records only; cumulative token_count snapshots are excluded.",
  copilot:
    "Only persisted local session shutdown metrics are included; active and unclosed sessions are unavailable.",
  cursor:
    "Only transcript records with explicit token counters are included; account and team reporting are excluded.",
  muse: "Default ~/.muse/sessions source only; custom homes are not covered.",
  devin: "Devin ACUs are not tokens and are not converted.",
  cliProxy: "Shared-proxy queues are excluded.",
};

export function mergeInstalledExternalProviders(
  discovered: ReadonlyArray<DesktopExternalUsageProviderSummary>,
  installed: ReadonlyArray<ServerProvider>,
): ReadonlyArray<DesktopExternalUsageProviderSummary> {
  const summaries = new Map(discovered.map((summary) => [summary.provider, summary]));
  for (const provider of installed) {
    if (!provider.installed) continue;
    const externalProvider = PROVIDER_MAPPING[provider.provider];
    const existing = summaries.get(externalProvider);
    if (existing && existing.status !== "not-detected") continue;
    summaries.set(externalProvider, {
      provider: externalProvider,
      status: SUPPORTED_LOCAL_USAGE_PROVIDERS.has(externalProvider) ? "no-data" : "unsupported",
      responseCount: null,
      detail:
        PROVIDER_COVERAGE_DETAILS[externalProvider] ??
        (SUPPORTED_LOCAL_USAGE_PROVIDERS.has(externalProvider)
          ? "Installed provider detected; no local session source was found."
          : "Installed provider detected; no qualified safe local usage source is available."),
    });
  }
  return [...summaries.values()];
}

export function hasIncompleteExternalCoverage(
  providers: ReadonlyArray<DesktopExternalUsageProviderSummary>,
  installed: ReadonlyArray<ServerProvider>,
): boolean {
  return mergeInstalledExternalProviders(providers, installed).some(
    (provider) =>
      provider.status === "partial" ||
      provider.status === "unsupported" ||
      provider.status === "no-data",
  );
}
