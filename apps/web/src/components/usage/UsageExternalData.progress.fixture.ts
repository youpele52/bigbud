import { vi } from "vitest";
import type {
  DesktopExternalUsageBridge,
  DesktopExternalUsageSummary,
} from "@bigbud/contracts/server/externalUsage.ts";
import type { ServerUsageRange } from "@bigbud/contracts/server/usage.ts";

export function makeProgressFixture() {
  const listeners = new Set<Parameters<DesktopExternalUsageBridge["onProgress"]>[0]>();
  return {
    setScanLease: vi.fn(async (_id: string, _range: ServerUsageRange | null) => {}),
    onProgress(listener: Parameters<DesktopExternalUsageBridge["onProgress"]>[0]) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    emit(range: ServerUsageRange, result: DesktopExternalUsageSummary) {
      for (const listener of listeners) listener(range, result);
    },
  };
}
