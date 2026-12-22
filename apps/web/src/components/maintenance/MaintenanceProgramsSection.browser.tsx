import "~/index.css";

import type { DesktopBridge } from "@bigbud/contracts/server/ipc.ts";
import type {
  MaintenanceProgram,
  MaintenanceSnapshot,
} from "@bigbud/contracts/server/maintenance.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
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
  installed: input.installed === undefined ? "1.0.0" : input.installed,
  running: input.running === undefined ? "1.0.0" : input.running,
  available: input.available === undefined ? "1.1.0" : input.available,
  canCheck: input.canCheck ?? true,
  checksEnabled: input.checksEnabled ?? true,
  ...(input.checkReason ? { checkReason: input.checkReason } : {}),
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
    failureAction: "draft",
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
  it("keeps program details collapsed until requested and supports keyboard toggling", async () => {
    const codex = program({
      id: "codex",
      name: "Codex",
      category: "program",
      installed: "0.177.4",
      path: "/opt/homebrew/bin/codex",
      canToggle: false,
    });
    await render(
      <MaintenanceProgramsSection
        snapshot={{ ...snapshot, programs: [codex, ...programs] }}
        onSnapshot={onSnapshot}
      />,
    );
    const trigger = page.getByRole("button", { name: "Toggle Codex details" });
    const location = page.getByText(/\/opt\/homebrew\/bin\/codex/u);
    await expect.element(trigger).toHaveAttribute("aria-expanded", "false");
    await expect.element(page.getByText(/0\.177\.4/u)).toBeVisible();
    await expect.element(location).not.toBeInTheDocument();
    await trigger.click();
    await expect.element(location).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Toggle Managed Copilot details" }))
      .toHaveAttribute("aria-expanded", "false");
    await userEvent.keyboard("{Enter}");
    await expect.element(trigger).toHaveAttribute("aria-expanded", "false");
    await expect.element(location).not.toBeInTheDocument();
    expect(maintenance).not.toHaveBeenCalled();
  });

  it("keeps checks independent of installation and global scheduling", async () => {
    const paused = { ...snapshot, policy: { ...snapshot.policy, checks: false } };
    await render(<MaintenanceProgramsSection snapshot={paused} onSnapshot={onSnapshot} />);

    for (const name of ["bigbud desktop", "Remote agent", "Managed Copilot"]) {
      await expect
        .element(page.getByRole("switch", { name: `Automatic checks for ${name}` }))
        .toBeVisible();
    }

    await page.getByRole("switch", { name: "Automatic checks for Managed Copilot" }).click();
    await expect
      .element(page.getByRole("button", { name: "Toggle Managed Copilot details" }))
      .toHaveAttribute("aria-expanded", "false");
    expect(maintenance).toHaveBeenCalledWith({
      action: "toggleChecks",
      revision: 12,
      installationId: "copilot",
      enabled: false,
    });
    const install = page.getByRole("switch", { name: "Auto-install updates for Managed Copilot" });
    await expect.element(install).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Toggle Managed Copilot details" }).click();
    await install.click();
    expect(maintenance).toHaveBeenLastCalledWith({
      action: "toggle",
      revision: 12,
      installationId: "copilot",
      enabled: false,
    });
  });

  it("checks manually with both schedules off and publishes the refreshed snapshot", async () => {
    const paused = {
      ...snapshot,
      policy: { ...snapshot.policy, checks: false },
      programs: [program({ id: "desktop", name: "Desktop", checksEnabled: false })],
    };
    await render(<MaintenanceProgramsSection snapshot={paused} onSnapshot={onSnapshot} />);
    await expect.element(page.getByRole("switch")).not.toBeChecked();
    await page.getByRole("button", { name: "Check now for Desktop" }).click();
    expect(maintenance).toHaveBeenCalledWith({ action: "checkProgram", installationId: "desktop" });
    expect(onSnapshot).toHaveBeenCalledWith(snapshot);
    await expect
      .element(page.getByRole("button", { name: "Toggle Desktop details" }))
      .toHaveAttribute("aria-expanded", "false");
  });

  it("allows retry after a rejected check without publishing stale data", async () => {
    maintenance.mockRejectedValueOnce(new Error("Offline"));
    await render(<MaintenanceProgramsSection snapshot={snapshot} onSnapshot={onSnapshot} />);
    const check = page.getByRole("button", { name: "Check now for Managed Copilot" });
    await check.click();
    await expect.element(check).toBeEnabled();
    expect(onSnapshot).not.toHaveBeenCalled();
    await check.click();
    expect(onSnapshot).toHaveBeenCalledWith(snapshot);
  });

  it("shows unsupported check reasons and manual guidance instead of controls", async () => {
    const external = program({
      id: "git",
      name: "Git",
      category: "program",
      canCheck: false,
      canToggle: false,
      checkReason: "No trusted update source.",
    });
    await render(
      <MaintenanceProgramsSection
        snapshot={{ ...snapshot, programs: [external] }}
        onSnapshot={onSnapshot}
      />,
    );
    await expect.element(page.getByText("No trusted update source.")).toBeVisible();
    await page.getByRole("button", { name: "Toggle Git details" }).click();
    await expect.element(page.getByText(/Update manually/u)).toBeVisible();
    await expect.element(page.getByRole("switch")).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: /now/u })).not.toBeInTheDocument();
  });

  it("shows why a tool can only be checked without opening its details", async () => {
    const tool = program({
      id: "cursor",
      name: "Cursor",
      category: "program",
      canToggle: false,
      reason: "Updating it this way has not been tested yet.",
    });
    await render(
      <MaintenanceProgramsSection
        snapshot={{ ...snapshot, programs: [tool] }}
        onSnapshot={onSnapshot}
      />,
    );
    await expect.element(page.getByText(/has not been tested yet/u)).toBeVisible();
  });

  it("expands available actions and history only for the selected installation", async () => {
    const desktop = program({ id: "desktop", name: "Desktop", canUpdate: true, enabled: false });
    const history = programs.map(({ id, name }) => ({
      id,
      installationId: id,
      timestamp: 100,
      type: "info" as const,
      title: `Checked ${name}`,
      description: "Finished",
    }));
    await render(
      <MaintenanceProgramsSection
        snapshot={{ ...snapshot, programs: [desktop], history }}
        onSnapshot={onSnapshot}
      />,
    );
    const update = page.getByRole("button", { name: "Update now for Desktop" });
    await expect.element(update).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Toggle Desktop details" }).click();
    await expect.element(page.getByText(/Checked bigbud desktop/u)).toBeVisible();
    await expect.element(page.getByText(/Checked Remote agent/u)).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Skip this release" })).toBeVisible();
    await update.click();
    expect(maintenance).toHaveBeenCalledWith({ action: "update", installationId: "desktop" });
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
      .element(page.getByRole("switch", { name: "Automatic checks for Poppler" }))
      .not.toBeInTheDocument();
  });
});
