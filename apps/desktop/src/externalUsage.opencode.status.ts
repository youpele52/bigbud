import type { DesktopExternalUsageProviderSummary } from "@bigbud/contracts/server/externalUsage.ts";

interface OpenCodeScanStatusInput {
  readonly openCodeResponseCount: number;
  readonly openCodeDetected: boolean;
  readonly openCodePartial: boolean;
  readonly done: boolean;
}

export function buildOpenCodeProviderStatus(
  scan: OpenCodeScanStatusInput,
): DesktopExternalUsageProviderSummary {
  const hasRecords = scan.openCodeResponseCount > 0;
  return {
    provider: "opencode",
    status: !scan.openCodeDetected
      ? "not-detected"
      : scan.openCodePartial
        ? "partial"
        : hasRecords
          ? "available"
          : scan.done
            ? "no-data"
            : "partial",
    responseCount: hasRecords ? scan.openCodeResponseCount : null,
    ...(hasRecords ? { granularity: "response" } : {}),
    detail: !scan.openCodeDetected
      ? "Local source not detected."
      : !scan.done
        ? "Scanning local OpenCode usage in bounded batches."
        : scan.openCodePartial
          ? "Some local database rows were skipped or changed during the scan."
          : hasRecords
            ? "Read from local OpenCode assistant-message usage records."
            : "Local database source detected; no usage records were available.",
  };
}
