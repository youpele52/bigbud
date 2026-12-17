import "~/index.css";

import type { DesktopBridge } from "@bigbud/contracts/server/ipc.ts";
import type { ServerProvider } from "@bigbud/contracts/server/server.providers.ts";
import type { MaintenanceSnapshot } from "@bigbud/contracts/server/maintenance.ts";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import { MaintenanceIncidentsSection } from "./MaintenanceIncidentsSection";

vi.mock("~/rpc/serverState", () => ({
  useServerProviders: () => [
    {
      provider: "claudeAgent",
      installed: true,
      version: null,
      checkedAt: "2026-01-01T00:00:00.000Z",
      slashCommands: [],
      skills: [],
      enabled: true,
      status: "ready",
      auth: { status: "authenticated" },
      models: [{ slug: "sonnet", name: "Sonnet", isCustom: false, capabilities: null }],
    } satisfies ServerProvider,
  ],
}));
vi.mock("../chat/provider/ProviderModelPicker", () => ({
  ProviderModelPicker: ({
    onProviderModelChange,
  }: {
    onProviderModelChange: (provider: "claudeAgent", model: string) => void;
  }) => (
    <button type="button" onClick={() => onProviderModelChange("claudeAgent", "sonnet")}>
      Choose model
    </button>
  ),
}));

const snapshot: MaintenanceSnapshot = {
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
  notifications: [],
  incidents: [
    {
      id: "incident-1",
      installationId: "install-1",
      title: "OpenCode could not update",
      suggestion: "Let bigbud find the problem and fix it in the background.",
      state: "new",
      detail: null,
      childId: null,
    },
  ],
  warning: null,
  timeZone: "UTC",
};

const maintenance = vi.fn();
const onSnapshot = vi.fn();

beforeEach(() => {
  maintenance.mockReset().mockResolvedValue(snapshot);
  onSnapshot.mockReset();
  window.desktopBridge = {
    getWindowRole: () => "main",
    maintenance,
  } as unknown as DesktopBridge;
});

afterEach(() => {
  delete window.desktopBridge;
  document.body.innerHTML = "";
});

async function mount() {
  const root = createRootRoute({
    component: () => <MaintenanceIncidentsSection snapshot={snapshot} onSnapshot={onSnapshot} />,
  });
  const router = createRouter({
    routeTree: root,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await render(<RouterProvider router={router} />);
}

describe("maintenance incident actions", () => {
  it("does not resolve if origin presentation was not committed", async () => {
    await mount();
    await page.getByRole("button", { name: "Resolve now" }).click();

    expect(maintenance).toHaveBeenCalledExactlyOnceWith({
      action: "present",
      incidentId: "incident-1",
      threadId: null,
    });
    expect(maintenance).not.toHaveBeenCalledWith({
      action: "resolve",
      incidentId: "incident-1",
    });
  });

  it("submits the explicit isolated model only after the user authorizes repair", async () => {
    const presentedSnapshot: MaintenanceSnapshot = {
      ...snapshot,
      incidents: [{ ...snapshot.incidents[0]!, state: "presented" }],
    };
    maintenance.mockImplementation(async () => presentedSnapshot);

    await mount();
    await page.getByRole("button", { name: "Choose model" }).click();
    await page.getByRole("button", { name: "Resolve with selected model" }).click();

    expect(maintenance).toHaveBeenCalledWith({
      action: "present",
      incidentId: "incident-1",
      threadId: null,
    });
    expect(maintenance).toHaveBeenCalledWith({
      action: "resolveWithModel",
      incidentId: "incident-1",
      modelSelection: { provider: "claudeAgent", model: "sonnet" },
    });
    expect(maintenance).not.toHaveBeenCalledWith({
      action: "resolve",
      incidentId: "incident-1",
    });
  });
});
