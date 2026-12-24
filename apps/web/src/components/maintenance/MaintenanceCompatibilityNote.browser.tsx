import "~/index.css";

import type { DesktopBridge } from "@bigbud/contracts/server/ipc.ts";
import type { MaintenanceProgram } from "@bigbud/contracts/server/maintenance.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import { getMaintenanceSnapshot, publishMaintenanceSnapshot } from "./maintenance.client";
import { makeOperation, makeProgram, makeSnapshot } from "./maintenance.operation.test.fixtures";
import { MaintenanceProgramsSection } from "./MaintenanceProgramsSection";
import { useMaintenanceSnapshot } from "./useMaintenanceSnapshot";

const NOTE =
  "bigbud is tested with Copilot 1.0.105. Copilot 1.0.113 may not work inside bigbud until bigbud updates. bigbud's own managed Copilot isn't affected.";
const maintenance = vi.fn();

function Harness() {
  const snapshot = useMaintenanceSnapshot();
  return snapshot ? (
    <MaintenanceProgramsSection snapshot={snapshot} onSnapshot={publishMaintenanceSnapshot} />
  ) : null;
}

const copilot = (input: Partial<MaintenanceProgram> = {}) =>
  makeProgram({
    name: "GitHub Copilot",
    installed: "1.0.105",
    available: "1.0.113",
    compatibilityNote: NOTE,
    ...input,
  });

const show = (program: MaintenanceProgram) => {
  publishMaintenanceSnapshot(makeSnapshot(program));
  return render(<Harness />);
};

const notes = () => document.querySelectorAll('[data-slot="maintenance-compatibility-note"]');

beforeEach(() => {
  maintenance.mockReset().mockImplementation(async () => getMaintenanceSnapshot());
  window.desktopBridge = {
    getWindowRole: () => "main",
    maintenance,
  } as unknown as DesktopBridge;
});

afterEach(() => {
  delete window.desktopBridge;
  publishMaintenanceSnapshot(null);
});

describe("Copilot compatibility note", () => {
  it("shows the amber note once on the row, collapsed or expanded, without blocking updates", async () => {
    await show(copilot());
    const note = page.getByText(NOTE);
    await expect.element(note).toBeVisible();
    expect(note.element().classList.contains("text-warning")).toBe(true);
    expect(note.element().classList.contains("text-xs")).toBe(true);
    expect(notes()).toHaveLength(1);

    await page.getByRole("button", { name: "Toggle GitHub Copilot details" }).click();
    await expect.element(note).toBeVisible();
    expect(notes()).toHaveLength(1);
    await expect
      .element(page.getByRole("button", { name: "Update now for GitHub Copilot" }))
      .toBeEnabled();
  });

  it("repeats the note in the approval dialog before the update is confirmed", async () => {
    const operation = makeOperation({
      id: "copilot-review",
      state: "needs_approval",
      digest: "digest-copilot-review",
      canCancel: true,
      changes: [{ name: "copilot", from: "1.0.105", to: "1.0.113", kind: "requested" }],
    });
    await show(copilot({ operation }));
    await page.getByRole("button", { name: "Review the GitHub Copilot update" }).click();

    const dialog = page.getByRole("alertdialog", { name: "Update GitHub Copilot?" });
    await expect.element(dialog).toMatchTextContent(NOTE);
    await expect.element(dialog.getByRole("button", { name: "Update", exact: true })).toBeEnabled();
  });

  it("renders nothing when the program carries no note", async () => {
    await show(copilot({ compatibilityNote: null }));
    await page.getByRole("button", { name: "Toggle GitHub Copilot details" }).click();
    await expect.element(page.getByText("Installed:")).toBeVisible();
    expect(notes()).toHaveLength(0);
  });
});
