import "~/index.css";

import type { DesktopBridge } from "@bigbud/contracts/server/ipc.ts";
import type { MaintenanceSnapshot } from "@bigbud/contracts/server/maintenance.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import { formatClock } from "~/utils/timestamp/timestamp.utils";
import { MaintenancePolicySection } from "./MaintenancePolicySection";

vi.mock("~/hooks/useTimestampFormat", () => ({ useTimestampFormat: () => "12-hour" }));

const snapshot: MaintenanceSnapshot = {
  revision: 4,
  policy: {
    checks: true,
    intervalDays: 3,
    startMinute: 120,
    endMinute: 300,
    allowBattery: false,
    allowMetered: false,
  },
  programs: [],
  history: [],
  notifications: [],
  incidents: [],
  warning: null,
  timeZone: "Europe/London",
};

const maintenance = vi.fn().mockResolvedValue(snapshot);
const onSnapshot = vi.fn();

beforeEach(() => {
  maintenance.mockClear().mockResolvedValue(snapshot);
  onSnapshot.mockClear();
  window.desktopBridge = {
    getWindowRole: () => "main",
    maintenance,
  } as unknown as DesktopBridge;
});

afterEach(() => {
  delete window.desktopBridge;
  document.body.innerHTML = "";
});

describe("maintenance schedule controls", () => {
  it("uses accessible shared settings controls and check-only action", async () => {
    await render(<MaintenancePolicySection snapshot={snapshot} onSnapshot={onSnapshot} />);

    await expect
      .element(page.getByRole("switch", { name: "Automatic maintenance checks" }))
      .toBeVisible();
    await expect
      .element(page.getByRole("combobox", { name: "Check frequency" }))
      .toMatchTextContent("3 days (default)");
    const start = formatClock(new Date(2000, 0, 15, 2), "12-hour", "minutes");
    const end = formatClock(new Date(2000, 0, 15, 5), "12-hour", "minutes");
    await expect
      .element(page.getByText(/Europe\/London/u))
      .toMatchTextContent(`from ${start} to ${end}`);
    await expect
      .element(page.getByRole("textbox", { name: "Maintenance window start" }))
      .toHaveValue("02:00");
    await expect
      .element(page.getByRole("textbox", { name: "Maintenance window end" }))
      .toHaveValue("05:00");

    await page.getByRole("button", { name: "Check now" }).click();
    expect(maintenance).toHaveBeenCalledExactlyOnceWith({ action: "check" });
    expect(maintenance.mock.calls[0]?.[0]).not.toHaveProperty("installationId");
  });

  it("saves metered network opt-in without changing other settings", async () => {
    await render(<MaintenancePolicySection snapshot={snapshot} onSnapshot={onSnapshot} />);
    await page.getByRole("switch", { name: "Allow maintenance on metered networks" }).click();
    expect(maintenance).toHaveBeenCalledExactlyOnceWith({
      action: "settings",
      revision: 4,
      policy: { ...snapshot.policy, allowMetered: true },
    });
  });

  it("rejects equal schedule endpoints without saving invalid policy", async () => {
    await render(<MaintenancePolicySection snapshot={snapshot} onSnapshot={onSnapshot} />);
    await page.getByRole("textbox", { name: "Maintenance window start" }).fill("05:00");

    await expect
      .element(page.getByRole("alert"))
      .toMatchTextContent("start and end times must be different");
    expect(maintenance).not.toHaveBeenCalled();
  });
});
