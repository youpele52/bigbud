import { BrowserWindow } from "electron";
import { readOwnedOpenCodeProfileRoot } from "../externalUsage.opencode.settings.ts";
import type { ServerUsageRange } from "@bigbud/contracts/server/usage.ts";
import { authorizedHandle } from "./ipcAuthorization";
import type { DesktopPreferencesStore } from "./desktopPreferences";
import { confirmLocalHistory } from "./localHistoryConsent";
import {
  getExternalUsageEnabled,
  getExternalUsageSummary,
  setExternalUsageEnabled,
  setExternalUsageScanLease,
  subscribeExternalUsageProgress,
} from "../externalUsage";

interface ExternalUsageIpcDeps {
  readonly getEnabledChannel: string;
  readonly getSummaryChannel: string;
  readonly setEnabledChannel: string;
  readonly setScanLeaseChannel: string;
  readonly progressChannel: string;
  readonly preferences: DesktopPreferencesStore;
  readonly serverSettingsPath?: string | undefined;
  readonly getMainWindow: () => BrowserWindow | null;
}

function isUsageRange(value: unknown): value is ServerUsageRange {
  return value === "24h" || value === "7d" || value === "30d" || value === "all";
}

export function registerExternalUsageIpcHandlers(deps: ExternalUsageIpcDeps): void {
  const senderLeases = new Map<Electron.WebContents, Set<string>>();
  const allLeases = new Map<string, { sender: Electron.WebContents; range: ServerUsageRange }>();
  const watchedSenders = new WeakSet<object>();
  const releaseSenderLeases = (sender: Electron.WebContents) => {
    const leases = senderLeases.get(sender);
    for (const id of leases ?? []) {
      setExternalUsageScanLease(deps.preferences, id, null);
      allLeases.delete(id);
    }
    leases?.clear();
    senderLeases.delete(sender);
  };
  subscribeExternalUsageProgress((range, summary) => {
    const window = deps.getMainWindow();
    if (
      window &&
      !window.isDestroyed() &&
      [...allLeases.values()].some(
        (lease) => lease.sender === window.webContents && lease.range === range,
      )
    ) {
      window.webContents.send(deps.progressChannel, range, summary);
    }
  });
  authorizedHandle(deps.getEnabledChannel, ["main"], () =>
    getExternalUsageEnabled(deps.preferences),
  );
  authorizedHandle(deps.getSummaryChannel, ["main"], (_event, range: unknown, refresh: unknown) =>
    isUsageRange(range)
      ? getExternalUsageSummary(
          deps.preferences,
          range,
          refresh === true,
          false,
          deps.serverSettingsPath
            ? () => readOwnedOpenCodeProfileRoot(deps.serverSettingsPath!)
            : undefined,
        )
      : null,
  );
  authorizedHandle(
    deps.setScanLeaseChannel,
    ["main"],
    (event, rawLeaseId: unknown, rawRange: unknown) => {
      const owner = BrowserWindow.fromWebContents(event.sender);
      if (!owner || owner !== deps.getMainWindow()) return false;
      if (typeof rawLeaseId !== "string" || rawLeaseId.length < 1 || rawLeaseId.length > 80)
        return false;
      const range = rawRange === null || isUsageRange(rawRange) ? rawRange : undefined;
      if (range === undefined) return false;
      let leases = senderLeases.get(event.sender);
      if (
        range !== null &&
        leases &&
        leases.size >= 8 &&
        !leases.has(`${event.sender.id}:${rawLeaseId}`)
      ) {
        return false;
      }
      if (!leases) {
        leases = new Set();
        senderLeases.set(event.sender, leases);
        if (!watchedSenders.has(event.sender)) {
          watchedSenders.add(event.sender);
          event.sender.on("did-start-navigation", (_navigation, _url, _inPlace, isMainFrame) => {
            if (isMainFrame) releaseSenderLeases(event.sender);
          });
          event.sender.on("render-process-gone", () => releaseSenderLeases(event.sender));
          event.sender.once("destroyed", () => releaseSenderLeases(event.sender));
        }
      }
      const leaseId = `${event.sender.id}:${rawLeaseId}`;
      setExternalUsageScanLease(
        deps.preferences,
        leaseId,
        range,
        deps.serverSettingsPath
          ? () => readOwnedOpenCodeProfileRoot(deps.serverSettingsPath!)
          : undefined,
      );
      if (range === null) {
        leases.delete(leaseId);
        allLeases.delete(leaseId);
      } else {
        leases.add(leaseId);
        allLeases.set(leaseId, { sender: event.sender, range });
      }
      return true;
    },
  );
  authorizedHandle(deps.setEnabledChannel, ["main"], async (event, rawEnabled: unknown) => {
    if (typeof rawEnabled !== "boolean") return false;
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (!owner || owner !== deps.getMainWindow()) return false;
    const result = await setExternalUsageEnabled(deps.preferences, rawEnabled, () =>
      confirmLocalHistory(owner),
    );
    if (!rawEnabled && result) {
      for (const id of allLeases.keys()) setExternalUsageScanLease(deps.preferences, id, null);
      allLeases.clear();
      senderLeases.clear();
    }
    return result;
  });
}
