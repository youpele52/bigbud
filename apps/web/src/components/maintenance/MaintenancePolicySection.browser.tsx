import "~/index.css";

import type { DesktopBridge } from "@bigbud/contracts/server/ipc.ts";
import type { MaintenanceSnapshot } from "@bigbud/contracts/server/maintenance.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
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
    failureAction: "draft",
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

  it("turns on automatic fixing only after one confirmation", async () => {
    await render(<MaintenancePolicySection snapshot={snapshot} onSnapshot={onSnapshot} />);
    const select = page.getByRole("combobox", { name: "When an update fails" });
    await expect.element(select).toMatchTextContent("Prepare a thread for me to send (default)");

    await select.click();
    await page.getByRole("option", { name: "Start fixing automatically" }).click();
    const dialog = page.getByRole("alertdialog", {
      name: "Start fixing failed updates automatically?",
    });
    await expect.element(dialog).toMatchTextContent("uses your plan's allowance");
    expect(maintenance).not.toHaveBeenCalled();
    await expect.element(dialog.getByRole("button", { name: "Cancel" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(dialog).not.toBeInTheDocument();
    expect(maintenance).not.toHaveBeenCalled();

    await select.click();
    await page.getByRole("option", { name: "Start fixing automatically" }).click();
    await dialog.getByRole("button", { name: "Start automatically" }).click();
    expect(maintenance).toHaveBeenCalledExactlyOnceWith({
      action: "settings",
      revision: 4,
      policy: { ...snapshot.policy, failureAction: "auto" },
    });
  });

  it("returns to preparing a thread without a confirmation", async () => {
    const auto: MaintenanceSnapshot = {
      ...snapshot,
      policy: { ...snapshot.policy, failureAction: "auto" },
    };
    await render(<MaintenancePolicySection snapshot={auto} onSnapshot={onSnapshot} />);
    await page.getByRole("combobox", { name: "When an update fails" }).click();
    await page.getByRole("option", { name: /Prepare a thread/u }).click();
    await expect
      .poll(() => maintenance)
      .toHaveBeenCalledExactlyOnceWith({
        action: "settings",
        revision: 4,
        policy: snapshot.policy,
      });
  });
});
