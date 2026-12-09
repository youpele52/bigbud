import type { DesktopExternalUsageSummary } from "@bigbud/contracts/server/externalUsage.ts";
import type { OpenCodeBatchCheckpoint } from "./externalUsage.opencode.ts";

export interface RangeScan {
  readonly generatedAt: Date;
  baseSummary: DesktopExternalUsageSummary["usage"] | null;
  providers: DesktopExternalUsageSummary["providers"];
  baseResponseCount: number;
  partial: boolean;
  openCodeDetected: boolean;
  openCodePartial: boolean;
  openCodeUncombinedCounters: DesktopExternalUsageSummary["providers"][number]["uncombinedCounters"];
  resetCount: number;
  readonly openCodeRecordIds: Set<string>;
  checkpoint: OpenCodeBatchCheckpoint | null;
  done: boolean;
  openCodeSummary: DesktopExternalUsageSummary["usage"] | null;
  openCodeResponseCount: number;
}

export function createRangeScan(generatedAt: Date): RangeScan {
  return {
    generatedAt,
    baseSummary: null,
    providers: [],
    baseResponseCount: 0,
    partial: false,
    openCodeDetected: false,
    openCodePartial: false,
    openCodeUncombinedCounters: undefined,
    resetCount: 0,
    openCodeRecordIds: new Set(),
    checkpoint: null,
    done: false,
    openCodeSummary: null,
    openCodeResponseCount: 0,
  };
}
