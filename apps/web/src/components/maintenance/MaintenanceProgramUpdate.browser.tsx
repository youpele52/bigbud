import "~/index.css";

import type { DesktopBridge } from "@bigbud/contracts/server/ipc.ts";
import type { MaintenanceProgram } from "@bigbud/contracts/server/maintenance.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { getMaintenanceSnapshot, publishMaintenanceSnapshot } from "./maintenance.client";
import { makeOperation, makeProgram, makeSnapshot } from "./maintenance.operation.test.fixtures";
import { MaintenanceProgramsSection } from "./MaintenanceProgramsSection";
import { MaintenanceRestartDialog } from "./MaintenanceRestartDialog";
import { useMaintenanceSnapshot } from "./useMaintenanceSnapshot";

const maintenance = vi.fn();
const restartApplication = vi.fn();

function Harness() {
  const snapshot = useMaintenanceSnapshot();
  return snapshot ? (
    <>
      <MaintenanceProgramsSection snapshot={snapshot} onSnapshot={publishMaintenanceSnapshot} />
      <MaintenanceRestartDialog programs={snapshot.programs} />
    </>
  ) : null;
}

const show = (program: MaintenanceProgram) => {
  publishMaintenanceSnapshot(makeSnapshot(program));
  return render(<Harness />);
};

const reviewOperation = (id: string) =>
  makeOperation({
    id,
    state: "needs_approval",
    digest: `digest-${id}`,
    canCancel: true,
    changes: [
      { name: "opencode", from: "1.0.0", to: "1.1.0", kind: "requested" },
      { name: "leptonica", from: "1.8", to: "1.9", kind: "dependency" },
      { name: "libnew", from: null, to: "2.0", kind: "dependency" },
    ],
    services: ["OpenCode service"],
    servicesShared: true,
    keepsOldCopy: false,
    waitingFor: ["Chat A"],
  });

const dialog = page.getByRole("alertdialog", { name: "Update OpenCode?" });

beforeEach(() => {
  maintenance.mockReset().mockImplementation(async () => getMaintenanceSnapshot());
  restartApplication.mockReset().mockResolvedValue(undefined);
  window.desktopBridge = {
    getWindowRole: () => "main",
    maintenance,
    restartApplication,
  } as unknown as DesktopBridge;
});

afterEach(() => {
  delete window.desktopBridge;
  publishMaintenanceSnapshot(null);
});

describe("tool update approval", () => {
  it("shows the full change list for an update started here and approves exactly that list", async () => {
    await show(makeProgram({ restartsService: "the OpenCode service" }));
    await page.getByRole("button", { name: "Toggle OpenCode details" }).click();
    await expect
      .element(page.getByText("Updating also restarts the OpenCode service."))
      .toBeVisible();
    maintenance.mockResolvedValueOnce(
      makeSnapshot(makeProgram({ operation: reviewOperation("started") })),
    );
    await page.getByRole("button", { name: "Update now for OpenCode" }).click();
    expect(maintenance).toHaveBeenCalledExactlyOnceWith({
      action: "update",
      installationId: "opencodeV2",
    });

    await expect.element(dialog).toMatchTextContent("1.0.0 to 1.1.0");
    await expect.element(dialog).toMatchTextContent("leptonica: 1.8 to 1.9");
    await expect.element(dialog).toMatchTextContent("libnew: 2.0 (new)");
    await expect.element(dialog).toMatchTextContent("Restarts OpenCode service after the update.");
    await expect.element(dialog).toMatchTextContent("Other apps using it will be interrupted");
    await expect.element(dialog).toMatchTextContent("current version is not kept");
    await expect
      .element(dialog.getByRole("list", { name: "The update will wait for" }))
      .toMatchTextContent("Chat A");
    await expect.element(dialog.getByRole("button", { name: "Cancel" })).toHaveFocus();

    maintenance.mockResolvedValueOnce(
      makeSnapshot(makeProgram({ operation: makeOperation({ id: "started", slow: true }) })),
    );
    await dialog.getByRole("button", { name: "Update", exact: true }).click();
    expect(maintenance).toHaveBeenLastCalledWith({
      action: "approve",
      operationId: "started",
      digest: "digest-started",
    });
    await expect.element(dialog).not.toBeInTheDocument();
    await expect
      .element(page.getByRole("status", { name: "OpenCode update" }))
      .toMatchTextContent("Installing… Taking longer than usual.");
    await expect
      .element(page.getByRole("button", { name: "Update now for OpenCode" }))
      .not.toBeInTheDocument();
  });

  it("waits for Review when another window or the schedule prepared the update", async () => {
    await show(makeProgram({ operation: reviewOperation("scheduled") }));
    const review = page.getByRole("button", { name: "Review the OpenCode update" });
    await expect.element(review).toBeVisible();
    await expect.element(dialog).not.toBeInTheDocument();

    await review.click();
    await expect.element(dialog).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(review).toHaveFocus();
    expect(maintenance).not.toHaveBeenCalled();

    await review.click();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    expect(maintenance).toHaveBeenCalledExactlyOnceWith({
      action: "cancelOperation",
      operationId: "scheduled",
    });
  });

  it("offers Cancel while waiting and removes it once cancelling is no longer safe", async () => {
    await show(
      makeProgram({
        operation: makeOperation({
          state: "waiting_for_tool",
          waitingFor: ["Chat A"],
          canCancel: true,
        }),
      }),
    );
    const cancel = page.getByRole("button", { name: "Cancel the OpenCode update" });
    await expect.element(page.getByText("Waiting for Chat A")).toBeVisible();
    await cancel.click();
    expect(maintenance).toHaveBeenCalledExactlyOnceWith({
      action: "cancelOperation",
      operationId: "operation-1",
    });
    publishMaintenanceSnapshot(makeSnapshot(makeProgram({ operation: makeOperation() })));
    await expect.element(cancel).not.toBeInTheDocument();
  });
});

describe("restart after a failed reconnect", () => {
  it("asks once, never restarts by itself, and leaves a button on the row", async () => {
    const program = makeProgram({ needsAppRestart: true, operation: makeOperation({ id: "r1" }) });
    const view = await show(program);
    const restartDialog = page.getByRole("alertdialog", {
      name: "OpenCode was updated, but bigbud couldn't reconnect. Restart bigbud?",
    });
    await expect.element(restartDialog.getByRole("button", { name: "Later" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(restartDialog).not.toBeInTheDocument();
    expect(restartApplication).not.toHaveBeenCalled();

    publishMaintenanceSnapshot(makeSnapshot({ ...program }));
    await view.unmount();
    await render(<Harness />);
    await expect.element(page.getByRole("button", { name: "Restart bigbud" })).toBeVisible();
    await expect.element(restartDialog).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Restart bigbud" }).click();
    expect(restartApplication).toHaveBeenCalledOnce();
  });

  it("restarts from the dialog when the user chooses it", async () => {
    await show(makeProgram({ needsAppRestart: true, operation: makeOperation({ id: "r2" }) }));
    await page.getByRole("alertdialog").getByRole("button", { name: "Restart bigbud" }).click();
    expect(restartApplication).toHaveBeenCalledOnce();
  });
});
