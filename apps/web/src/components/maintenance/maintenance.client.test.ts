import type { DesktopBridge } from "@bigbud/contracts/server/ipc.ts";
import type { MaintenanceSnapshot } from "@bigbud/contracts/server/maintenance.ts";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  callMaintenance,
  getMaintenanceSnapshot,
  publishMaintenanceSnapshot,
  readMaintenanceBridge,
  subscribeMaintenance,
} from "./maintenance.client";

const snapshot = {
  revision: 1,
  policy: {
    checks: true,
    intervalDays: 3,
    startMinute: 120,
    endMinute: 300,
    allowBattery: false,
    allowMetered: false,
    failureAction: "draft",
  },
  programs: [],
  history: [],
  notifications: [],
  incidents: [],
  warning: null,
  timeZone: "UTC",
} satisfies MaintenanceSnapshot;

const setBridge = (bridge: DesktopBridge | undefined) => {
  vi.stubGlobal("window", { desktopBridge: bridge });
};

const restoreWindow = () => {
  publishMaintenanceSnapshot(null);
  vi.unstubAllGlobals();
};

afterEach(restoreWindow);

describe("maintenance bridge client", () => {
  it("only invokes maintenance in the main desktop window and publishes snapshots", async () => {
    const maintenance = vi.fn().mockResolvedValue(snapshot);
    setBridge({
      getWindowRole: () => "main",
      maintenance,
    } as unknown as DesktopBridge);
    const listener = vi.fn();
    const unsubscribe = subscribeMaintenance(listener);

    const result = await callMaintenance({ action: "snapshot" });

    expect(result).toEqual(snapshot);
    expect(maintenance).toHaveBeenCalledExactlyOnceWith({ action: "snapshot" });
    expect(getMaintenanceSnapshot()).toEqual(snapshot);
    expect(listener).toHaveBeenCalledOnce();
    unsubscribe();
  });

  it("does not expose the maintenance bridge to non-main windows", async () => {
    const maintenance = vi.fn();
    setBridge({
      getWindowRole: () => "compact-chat",
      maintenance,
    } as unknown as DesktopBridge);

    expect(readMaintenanceBridge()).toBeUndefined();
    expect(await callMaintenance({ action: "snapshot" })).toBeNull();
    expect(maintenance).not.toHaveBeenCalled();
  });

  it("does not call a bridge in a regular browser window", async () => {
    setBridge(undefined);
    expect(readMaintenanceBridge()).toBeUndefined();
    expect(await callMaintenance({ action: "snapshot" })).toBeNull();
  });
});
