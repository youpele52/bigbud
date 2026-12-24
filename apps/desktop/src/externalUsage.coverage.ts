import type { DesktopExternalUsageProviderSummary } from "@bigbud/contracts/server/externalUsage.ts";

type FileSource = Exclude<
  DesktopExternalUsageProviderSummary["provider"],
  "opencode" | "cliProxy" | "devin" | "antigravity"
>;
const scope: Record<FileSource, string> = {
  claude: "Assistant replies and separately metered advisor replies.",
  codex:
    "Response records when available. For cumulative-only sessions, the session total is counted once in All → Split.",
  copilot: "Completed session totals only. Shown in All → Split.",
  cursor: "Local assistant replies with token counters; excludes account and team activity.",
  muse: "Metered completions in the default Muse sessions folder.",
  ohMyPi: "Assistant replies and metered usage entries in local JSONL sessions.",
  pi: "Assistant replies and metered usage entries, including compaction.",
};

export function localFileCoverageDetail(
  provider: FileSource,
  detected: boolean,
  partial: boolean,
  count: number,
) {
  if (!detected) return "No local source found.";
  if (!count) return `${scope[provider]} No countable records found.`;
  return partial ? `${scope[provider]} Some records were skipped.` : scope[provider];
}
