import "~/index.css";

import type { DesktopBridge } from "@bigbud/contracts/server/ipc.ts";
import type {
  MaintenanceProgram,
  MaintenanceSnapshot,
} from "@bigbud/contracts/server/maintenance.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import { MaintenanceProgramsSection } from "./MaintenanceProgramsSection";

const program = (
  input: Partial<MaintenanceProgram> & Pick<MaintenanceProgram, "id" | "name">,
): MaintenanceProgram => ({
  id: input.id,
  name: input.name,
  host: input.host ?? "This computer",
  category: input.category ?? "managed",
  installer: input.installer ?? "bigbud",
  path: input.path ?? "/Applications/bigbud",
  installed: input.installed ?? "1.0.0",
  running: input.running ?? "1.0.0",
  available: input.available ?? "1.1.0",
  enabled: input.enabled ?? true,
  canToggle: input.canToggle ?? true,
  canUpdate: input.canUpdate ?? false,
  canCancel: input.canCancel ?? false,
  status: input.status ?? "ready",
  reason: input.reason ?? null,
  releaseNotes: input.releaseNotes ?? null,
  progress: input.progress ?? null,
  lastChecked: input.lastChecked ?? null,
  nextCheck: input.nextCheck ?? null,
});

const programs = [
  program({ id: "desktop", name: "bigbud desktop", category: "managed" }),
  program({ id: "remote-agent", name: "Remote agent", category: "managed" }),
  program({ id: "copilot", name: "Managed Copilot", category: "managed" }),
  program({
    id: "poppler",
    name: "Poppler",
    category: "missing",
    canToggle: false,
    canUpdate: false,
    installed: null,
    running: null,
    available: null,
    status: "missing",
  }),
];

const snapshot: MaintenanceSnapshot = {
  revision: 12,
  policy: {
    checks: true,
    intervalDays: 3,
    startMinute: 120,
    endMinute: 300,
    allowBattery: false,
    allowMetered: false,
  },
  programs,
  history: [],
  notifications: [],
  incidents: [],
  warning: null,
  timeZone: "UTC",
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

describe("maintenance installation rows", () => {
  it("shows switches for managed rows explicitly marked toggleable", async () => {
    await render(<MaintenanceProgramsSection snapshot={snapshot} onSnapshot={onSnapshot} />);

    for (const name of ["bigbud desktop", "Remote agent", "Managed Copilot"]) {
      await expect
        .element(page.getByRole("switch", { name: `Automatic updates for ${name}` }))
        .toBeVisible();
    }

    await page.getByRole("switch", { name: "Automatic updates for Managed Copilot" }).click();
    expect(maintenance).toHaveBeenCalledWith({
      action: "toggle",
      revision: 12,
      installationId: "copilot",
      enabled: false,
    });
  });

  it("keeps missing utilities setup-only and does not direct them to Providers", async () => {
    await render(<MaintenanceProgramsSection snapshot={snapshot} onSnapshot={onSnapshot} />);

    await expect.element(page.getByText("Poppler", { exact: true })).toBeVisible();
    await expect.element(page.getByText(/Set up manually from the original source/u)).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Open Providers" }))
      .not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Update now" })).not.toBeInTheDocument();
    await expect
      .element(page.getByRole("switch", { name: "Automatic updates for Poppler" }))
      .not.toBeInTheDocument();
  });
});
