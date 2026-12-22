import type { ServerUsageRange, ServerUsageSummaryResult } from "./usage.ts";

export type DesktopExternalUsageProvider =
  | "antigravity"
  | "claude"
  | "codex"
  | "copilot"
  | "cursor"
  | "devin"
  | "muse"
  | "opencode"
  | "pi"
  | "ohMyPi"
  | "cliProxy";

export type DesktopExternalUsageStatus =
  | "available"
  | "partial"
  | "no-data"
  | "not-detected"
  | "unsupported";

/** Source/coverage status without provider paths or raw session records. */
export interface DesktopExternalUsageProviderSummary {
  readonly provider: DesktopExternalUsageProvider;
  readonly status: DesktopExternalUsageStatus;
  readonly responseCount: number | null;
  readonly granularity?: "response" | "aggregate" | "session";
  readonly detail: string;
  /** Latest observed ambiguous provider counters, not range totals. Only allowlisted numeric usage fields. */
  readonly uncombinedCounters?: ReadonlyArray<{ readonly field: string; readonly value: number }>;
}

export interface DesktopExternalUsageSummary {
  readonly enabled: boolean;
  /** False while bounded local-source batches remain in the main-process scheduler. */
  readonly scanComplete?: boolean;
  readonly generatedAt: string;
  /** Deduplicated provider response records within the requested range, not a turn count. */
  readonly responseCount: number | null;
  readonly usage: ServerUsageSummaryResult;
  readonly providers: ReadonlyArray<DesktopExternalUsageProviderSummary>;
}

export interface DesktopExternalUsageBridge {
  /** Reads only the saved opt-in; does not inspect provider sources. */
  getEnabled: () => Promise<boolean>;
  getSummary: (range: ServerUsageRange, refresh?: boolean) => Promise<DesktopExternalUsageSummary>;
  /** Lease visible scan work to this window; null releases the lease. */
  setScanLease: (leaseId: string, range: ServerUsageRange | null) => Promise<void>;
  onProgress: (
    listener: (range: ServerUsageRange, summary: DesktopExternalUsageSummary) => void,
  ) => () => void;
  /** First enable in a desktop session requires confirmation in a trusted app-owned dialog. */
  setEnabled: (enabled: boolean) => Promise<boolean>;
}
