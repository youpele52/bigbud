import { expect, it, vi } from "vitest";
import type { RemoteBackendDetailsResult } from "@bigbud/contracts/server/remoteBackendManagement.ts";
import { managedBackendInventory, type RemoteBackendInventorySource } from "./managedBackend.ts";

const details: RemoteBackendDetailsResult = {
  backends: [
    {
      profileId: "profile-1",
      label: "Build host",
      executionTargetId: "ssh-target-1",
      host: { host: "build.example", user: "operator", port: "2222" },
      version: "0.4.2",
      bootEnabled: true,
      installedAt: "2026-12-01T10:00:00.000Z",
      runState: "running",
      checkedAt: "2026-12-15T10:00:00.000Z",
    },
    {
      profileId: "profile-2",
      label: "Offline host",
      executionTargetId: "ssh-target-2",
      host: { host: "offline.example" },
      version: "0.4.1",
      bootEnabled: false,
      installedAt: "2026-11-01T10:00:00.000Z",
      runState: "unknown",
    },
  ],
};

it("uses locally persisted profiles and cached status without refreshing over SSH", async () => {
  const getRemoteBackendDetails = vi.fn<RemoteBackendInventorySource["getRemoteBackendDetails"]>(
    async () => details,
  );
  const source: RemoteBackendInventorySource = { getRemoteBackendDetails };

  const rows = await managedBackendInventory(source);

  expect(getRemoteBackendDetails).toHaveBeenCalledOnce();
  expect(getRemoteBackendDetails.mock.calls[0]?.[0]).toEqual({ refresh: false });
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatchObject({
    evidence: expect.any(String),
    program: {
      id: "managed-backend:profile-1",
      name: "Managed remote backend",
      category: "managed",
      host: "operator@build.example:2222",
      installer: "bigbud managed backend",
      installed: null,
      running: null,
      available: null,
      enabled: false,
      canToggle: false,
      canUpdate: false,
      status: "Running · Last deployed 0.4.2",
      lastChecked: Date.parse("2026-12-15T10:00:00.000Z"),
      reason: expect.stringContaining("manual-only"),
    },
  });
  expect(rows[1]?.program.status).toBe("Status unknown · Last deployed 0.4.1");
  expect(rows[1]?.program.lastChecked).toBeNull();
  expect(rows[1]?.program.reason).toContain("authority, drain, backup and consent");
});

it("returns no managed backends when that local service is unavailable", async () => {
  await expect(managedBackendInventory(undefined)).resolves.toEqual([]);
});

it("does not hide failures reading the trusted local inventory", async () => {
  const source: RemoteBackendInventorySource = {
    getRemoteBackendDetails: async () => {
      throw new Error("local inventory unavailable");
    },
  };

  await expect(managedBackendInventory(source)).rejects.toThrow("local inventory unavailable");
});
