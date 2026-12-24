import "~/index.css";
import { ToastProvider } from "../ui/toast";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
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
  suggestion: "Review the prepared thread and send it to fix this.",
  state: "new",
  detail: null,
  childId: null,
  draft: {
    threadId: "repair-thread-1",
    title: "Fix the OpenCode update",
    prompt: "Find out why this update failed, then fix it.",
    modelSelection: { provider: "codex", model: "gpt-5" },
    modelNote: "Claude is not ready, so Codex was chosen.",
  },
};

const prepareRepairDraft = vi.hoisted(() => vi.fn(async () => "repair-thread-1"));
vi.mock("./maintenance.repairDraft", () => ({ prepareRepairDraft }));

const baseSnapshot: MaintenanceSnapshot = {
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
          <Outlet />
        </ToastProvider>
      ) : (
        <Toast.Provider toastManager={toastManager} timeout={0}>
          <MaintenanceCoordinator />
        </Toast.Provider>
      ),
  });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/", component: () => null }),
      createRoute({
        getParentRoute: () => root,
        path: "/$threadId",
        component: () => <p>Thread opened</p>,
      }),
    ]),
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
  prepareRepairDraft.mockClear();
});

afterEach(() => {
  toastManager.close();
  delete window.desktopBridge;
  publishMaintenanceSnapshot(null);
  vi.restoreAllMocks();
});

describe("maintenance notifications", () => {
  it("presents the incident, then opens the prepared thread without sending anything", async () => {
    await page.viewport(332, 720);
    await mount();
    await expect.element(page.getByRole("alert")).toMatchTextContent("OpenCode could not update");
    await expect.element(page.getByText(/so Codex was chosen/u)).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Dismiss" })).toBeVisible();
    await expect
      .poll(() => maintenance.mock.calls.map(([input]) => input.action))
      .toEqual(expect.arrayContaining(["snapshot", "present", "ack"]));
    expect(toastManager.add).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error", timeout: 0 }),
    );
    expect(prepareRepairDraft).not.toHaveBeenCalled();

    await page.getByRole("button", { name: "Review and send" }).click();
    await expect.element(page.getByText("Thread opened")).toBeVisible();
    expect(prepareRepairDraft).toHaveBeenCalledExactlyOnceWith(incident.draft);
    // The banner must not cover the draft it opened.
    await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
    expect(maintenance).not.toHaveBeenCalledWith(expect.objectContaining({ action: "dismiss" }));
  });

  it("reports a draft that could not be opened and keeps the banner", async () => {
    prepareRepairDraft.mockRejectedValueOnce(new Error("Storage is full"));
    await mount();
    await page.getByRole("button", { name: "Review and send" }).click();
    await expect
      .poll(() => toastManager.add)
      .toHaveBeenCalledWith(
        expect.objectContaining({ type: "error", title: "Could not open the repair thread" }),
      );
    await expect.element(page.getByRole("button", { name: "Review and send" })).toBeEnabled();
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

  it("dismisses only through the explicit Dismiss action", async () => {
    await mount();
    await page.getByRole("button", { name: "Dismiss" }).click();
    expect(maintenance).toHaveBeenCalledWith({ action: "dismiss", incidentId: "incident-1" });
  });
});
