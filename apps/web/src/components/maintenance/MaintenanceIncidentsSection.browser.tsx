import "~/index.css";

import type { DesktopBridge } from "@bigbud/contracts/server/ipc.ts";
import type {
  MaintenanceIncident,
  MaintenanceSnapshot,
} from "@bigbud/contracts/server/maintenance.ts";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { publishMaintenanceSnapshot } from "./maintenance.client";
import { MaintenanceIncidentsSection } from "./MaintenanceIncidentsSection";

const prepareRepairDraft = vi.hoisted(() => vi.fn(async () => "repair-thread-1"));
vi.mock("./maintenance.repairDraft", () => ({ prepareRepairDraft }));

const incident: MaintenanceIncident = {
  id: "incident-1",
  installationId: "install-1",
  title: "OpenCode could not update",
  suggestion: "Review the prepared thread and send it to fix this.",
  state: "new",
  detail: null,
  childId: null,
  draft: {
    threadId: "repair-thread-1",
    title: "Fix the OpenCode update",
    prompt: "Find out why this update failed, then fix it.",
    modelSelection: null,
    modelNote: "No provider is ready. Choose a model before you send.",
  },
};

const snapshotWith = (item: MaintenanceIncident): MaintenanceSnapshot => ({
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
  incidents: [item],
  warning: null,
  timeZone: "UTC",
});

const maintenance = vi.fn();

beforeEach(() => {
  prepareRepairDraft.mockClear();
  maintenance.mockReset().mockResolvedValue(snapshotWith(incident));
  window.desktopBridge = {
    getWindowRole: () => "main",
    maintenance,
  } as unknown as DesktopBridge;
});

afterEach(() => {
  delete window.desktopBridge;
  publishMaintenanceSnapshot(null);
});

async function mount(item: MaintenanceIncident) {
  const root = createRootRoute({ component: Outlet });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/",
        component: () => <MaintenanceIncidentsSection snapshot={snapshotWith(item)} />,
      }),
      createRoute({ getParentRoute: () => root, path: "/$threadId", component: () => null }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await render(<RouterProvider router={router} />);
  return router;
}

const button = (name: RegExp) => page.getByRole("button", { name });

describe("maintenance incident actions", () => {
  it("shows the model note and opens the prepared thread from the keyboard", async () => {
    const router = await mount(incident);
    await expect.element(page.getByText(/Choose a model before you send/u)).toBeVisible();
    await userEvent.keyboard("{Tab}{Tab}");
    await expect.element(button(/^Review and send a fix for OpenCode/u)).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => router.state.location.pathname).toBe("/repair-thread-1");
    expect(prepareRepairDraft).toHaveBeenCalledExactlyOnceWith(incident.draft);
    expect(maintenance).not.toHaveBeenCalled();
  });

  it("does not dismiss a new incident until its presentation is confirmed", async () => {
    await mount(incident);
    await button(/^Dismiss/u).click();
    await expect.element(button(/^Dismiss/u)).toBeEnabled();
    expect(maintenance).toHaveBeenCalledExactlyOnceWith({
      action: "present",
      incidentId: "incident-1",
      threadId: null,
    });

    maintenance.mockResolvedValue(snapshotWith({ ...incident, state: "presented" }));
    await button(/^Dismiss/u).click();
    await expect
      .poll(() => maintenance)
      .toHaveBeenLastCalledWith({ action: "dismiss", incidentId: "incident-1" });
  });

  it("offers only Dismiss when an old incident has no draft", async () => {
    await mount({ ...incident, state: "presented", draft: null });
    await expect.element(button(/^Dismiss/u)).toBeVisible();
    await expect.element(button(/^Review and send/u)).not.toBeInTheDocument();
    await expect.element(button(/^Open thread/u)).not.toBeInTheDocument();
  });

  it("opens the repair thread once it exists instead of preparing another", async () => {
    const router = await mount({ ...incident, state: "repairing", childId: "sent-thread" });
    await expect.element(button(/^Review and send/u)).not.toBeInTheDocument();
    await button(/^Open thread for OpenCode/u).click();
    await expect.poll(() => router.state.location.pathname).toBe("/sent-thread");
    expect(prepareRepairDraft).not.toHaveBeenCalled();
  });
});
