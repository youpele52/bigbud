import "~/index.css";
import { ToastProvider } from "../ui/toast";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { DesktopBridge } from "@bigbud/contracts/server/ipc.ts";
import type {
  MaintenanceIncident,
  MaintenanceSnapshot,
} from "@bigbud/contracts/server/maintenance.ts";
import { Toast } from "@base-ui/react/toast";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import { MaintenanceCoordinator } from "./MaintenanceCoordinator";
import { publishMaintenanceSnapshot } from "./maintenance.client";
import { toastManager } from "../ui/toast.manager";

const incident: MaintenanceIncident = {
  id: "incident-1",
  installationId: "install-1",
  title: "OpenCode could not update",
  suggestion: "Let bigbud find the problem and fix it in the background.",
  state: "new",
  detail: null,
  childId: null,
};

const baseSnapshot: MaintenanceSnapshot = {
  revision: 1,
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
  notifications: [
    {
      id: "notice-1:start",
      installationId: "install-1",
      timestamp: 1,
      type: "error",
      title: "Update failed",
      description: "The update could not be verified.",
    },
  ],
  incidents: [incident],
  warning: null,
  timeZone: "UTC",
};

function mount(renderToasts = true) {
  const root = createRootRoute({
    component: () =>
      renderToasts ? (
        <ToastProvider>
          <MaintenanceCoordinator />
        </ToastProvider>
      ) : (
        <Toast.Provider toastManager={toastManager} timeout={0}>
          <MaintenanceCoordinator />
        </Toast.Provider>
      ),
  });
  const router = createRouter({
    routeTree: root,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(<RouterProvider router={router} />);
}

let state: MaintenanceSnapshot;
let maintenance: ReturnType<typeof vi.fn>;

beforeEach(() => {
  state = {
    ...baseSnapshot,
    incidents: [incident],
    notifications: [...baseSnapshot.notifications],
  };
  maintenance = vi.fn(async (input: { action: string }) => {
    if (input.action === "present") {
      state = {
        ...state,
        revision: state.revision + 1,
        incidents: [{ ...incident, state: "presented" }],
      };
    } else if (input.action === "dismiss") {
      state = {
        ...state,
        revision: state.revision + 1,
        incidents: [{ ...incident, state: "dismissed" }],
      };
    } else if (input.action === "resolve") {
      state = {
        ...state,
        revision: state.revision + 1,
        incidents: [{ ...incident, state: "repairing" }],
      };
    } else if (input.action === "ack") {
      state = { ...state, notifications: [] };
    }
    return state;
  });
  window.desktopBridge = {
    getWindowRole: () => "main",
    maintenance,
  } as unknown as DesktopBridge;
  vi.spyOn(toastManager, "add");
});

afterEach(() => {
  toastManager.close();
  delete window.desktopBridge;
  publishMaintenanceSnapshot(null);
  vi.restoreAllMocks();
});

describe("maintenance notifications", () => {
  it("presents the incident before offering Resolve now or Never mind", async () => {
    await page.viewport(332, 720);
    await mount();
    await expect.element(page.getByRole("alert")).toMatchTextContent("OpenCode could not update");
    await expect.element(page.getByRole("button", { name: "Never mind" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Resolve now" })).toBeVisible();
    await expect
      .poll(() => maintenance.mock.calls.map(([input]) => input.action))
      .toEqual(expect.arrayContaining(["snapshot", "present", "ack"]));
    expect(toastManager.add).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error", timeout: 0 }),
    );

    const presentCall = maintenance.mock.calls.findIndex(([input]) => input.action === "present");
    await page.getByRole("button", { name: "Resolve now" }).click();
    const resolveCall = maintenance.mock.calls.findIndex(([input]) => input.action === "resolve");
    expect(presentCall).toBeGreaterThanOrEqual(0);
    expect(resolveCall).toBeGreaterThan(presentCall);
    expect(maintenance).toHaveBeenCalledWith({ action: "resolve", incidentId: "incident-1" });
    await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
    expect(toastManager.add).toHaveBeenCalledWith(
      expect.objectContaining({ type: "info", title: "Repair started" }),
    );
  });

  it("leaves a queued notice unseen when the renderer never mounts the toast", async () => {
    const view = await mount(false);
    await expect.poll(() => toastManager.add).toHaveBeenCalled();
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    expect(maintenance).not.toHaveBeenCalledWith({ action: "ack", eventId: "notice-1:start" });
    await view.unmount();
  });

  it("retries presentation when the server does not confirm the first origin binding", async () => {
    let presentations = 0;
    maintenance.mockImplementation(async (input: { action: string }) => {
      if (input.action === "present") {
        presentations += 1;
        if (presentations > 1) {
          state = {
            ...state,
            incidents: [{ ...incident, state: "presented" }],
          };
        }
      } else if (input.action === "ack") {
        state = { ...state, notifications: [] };
      }
      return state;
    });

    await mount();

    await expect.element(page.getByRole("alert")).toBeVisible();
    expect(presentations).toBe(2);
  });

  it("dismisses only through the explicit Never mind action", async () => {
    await mount();
    await page.getByRole("button", { name: "Never mind" }).click();
    expect(maintenance).toHaveBeenCalledWith({ action: "dismiss", incidentId: "incident-1" });
  });
});
