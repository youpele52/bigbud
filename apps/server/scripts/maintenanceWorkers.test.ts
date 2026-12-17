import { describe, expect, it } from "vitest";

import { serverMaintenanceWorkerPath } from "./maintenanceWorkers.ts";

describe("standalone maintenance worker packaging", () => {
  it("keeps worker artifacts inside the server dist package", () => {
    expect(serverMaintenanceWorkerPath("/package", "bigbud-maintenance", "darwin")).toBe(
      "/package/dist/maintenance/bin/bigbud-maintenance",
    );
    expect(serverMaintenanceWorkerPath("/package", "bigbud-delivery", "win32")).toBe(
      "/package/dist/delivery/bin/bigbud-delivery.exe",
    );
  });
});
