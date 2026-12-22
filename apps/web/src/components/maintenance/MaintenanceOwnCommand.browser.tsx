import "~/index.css";

import type { DesktopBridge } from "@bigbud/contracts/server/ipc.ts";
import type {
  MaintenanceProgram,
  MaintenanceSnapshot,
} from "@bigbud/contracts/server/maintenance.ts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import { MaintenanceProgramsSection } from "./MaintenanceProgramsSection";

const program = (patch: Partial<MaintenanceProgram>): MaintenanceProgram => ({
  id: "muse",
  name: "Muse Code",
  host: "This computer",
  category: "program",
  installer: "Unknown",
  path: "/bin/muse",
  installed: "1.0.0",
  running: null,
  available: null,
  enabled: false,
  canCheck: false,
  canToggle: false,
  canUpdate: false,
  canCancel: false,
  canSetCommand: true,
  status: "Manual update",
  reason: null,
  releaseNotes: null,
  progress: null,
  lastChecked: null,
  nextCheck: null,
  ...patch,
});
const own = program({
  id: "custom:one",
  name: "ripgrep",
  installer: "Your command",
  status: "Uses your command",
  enabled: true,
  canToggle: true,
  canUpdate: true,
  addedByUser: true,
  ownCommand: { command: "brew upgrade ripgrep", program: "rg", website: null },
});
const snapshot = (programs: MaintenanceProgram[], canAddTools = true): MaintenanceSnapshot => ({
  revision: 7,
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
  canAddTools,
  timeZone: "UTC",
});

const maintenance = vi.fn();
const onSnapshot = vi.fn();
const show = (state: MaintenanceSnapshot) =>
  render(<MaintenanceProgramsSection snapshot={state} onSnapshot={onSnapshot} />);

beforeEach(() => {
  onSnapshot.mockClear();
  maintenance.mockReset().mockResolvedValue(snapshot([own]));
  window.desktopBridge = {
    getWindowRole: () => "main",
    maintenance,
  } as unknown as DesktopBridge;
});
afterEach(() => {
  delete window.desktopBridge;
});

it("adds a tool with its name and command", async () => {
  await show(snapshot([]));
  await page.getByRole("button", { name: "Add a tool" }).click();
  await page.getByRole("button", { name: "Add tool" }).click();
  await expect.element(page.getByText("Enter a name.")).toBeVisible();
  await expect.element(page.getByText("Enter the update command.")).toBeVisible();
  expect(maintenance).not.toHaveBeenCalled();

  await page.getByLabelText("Name").fill("ripgrep");
  await page.getByLabelText("Update command").fill("brew upgrade ripgrep");
  await page.getByLabelText("Program (optional)").fill("rg");
  await page.getByLabelText("Website (optional)").fill("example.com");
  await page.getByRole("button", { name: "Add tool" }).click();
  expect(maintenance).toHaveBeenCalledExactlyOnceWith({
    action: "saveCommand",
    revision: 7,
    installationId: null,
    name: "ripgrep",
    command: "brew upgrade ripgrep",
    program: "rg",
    website: "https://example.com",
    automatic: true,
  });
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  expect(onSnapshot).toHaveBeenCalledOnce();
});

it("lets a listed tool use a typed command, and keeps the form open when saving fails", async () => {
  maintenance.mockResolvedValue(null);
  await show(snapshot([program({})]));
  await page.getByRole("button", { name: "Toggle Muse Code details" }).click();
  await page.getByRole("button", { name: "Use your own command for Muse Code" }).click();
  await expect.element(page.getByLabelText("Name")).not.toBeInTheDocument();
  await page.getByLabelText("Update command").fill("curl -fsSL https://example.com/i.sh | sh");
  await page.getByRole("button", { name: "Save" }).click();
  await expect.element(page.getByText(/^Could not save this command/u)).toBeVisible();
  expect(maintenance).toHaveBeenCalledWith(
    expect.objectContaining({ installationId: "muse", automatic: false }),
  );
});

it("updates, edits and removes an added tool", async () => {
  await show(snapshot([own]));
  await expect.element(page.getByText("Check now")).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Toggle ripgrep details" }).click();
  await expect.element(page.getByText("brew upgrade ripgrep")).toBeVisible();
  await expect.element(page.getByText("Not run yet")).toBeVisible();
  await page.getByRole("button", { name: "Update now for ripgrep" }).click();
  expect(maintenance).toHaveBeenCalledWith({ action: "update", installationId: "custom:one" });

  await page.getByRole("button", { name: "Edit ripgrep" }).click();
  await expect.element(page.getByLabelText("Program (optional)")).toHaveValue("rg");
  await page.getByRole("button", { name: "Cancel" }).click();

  await page.getByRole("button", { name: "Remove ripgrep" }).click();
  await expect.element(page.getByText("The tool itself stays installed.")).toBeVisible();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
  expect(maintenance).toHaveBeenCalledWith({
    action: "removeCommand",
    installationId: "custom:one",
  });
});

it("offers nothing where commands are not supported", async () => {
  await show(snapshot([program({ canSetCommand: false })], false));
  await expect.element(page.getByRole("button", { name: "Add a tool" })).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Toggle Muse Code details" }).click();
  await expect
    .element(page.getByRole("button", { name: "Use your own command for Muse Code" }))
    .not.toBeInTheDocument();
});
