import { expect, it, vi } from "vitest";
import type { MaintenanceSnapshot } from "@bigbud/contracts/server/maintenance.ts";
import { maintenanceAuthority } from "./maintenance.authority";

const windowFor = (id: number) => ({
  id,
  isDestroyed: () => false,
  isFocused: vi.fn(() => true),
  getURL: vi.fn(() => "chat-a"),
});
const snapshot = { notifications: [{ id: "notice" }] } as unknown as MaintenanceSnapshot;
it.each(["toggle", "toggleChecks"] as const)(
  "rejects stale grants during and after %s",
  async (action) => {
    const authority = maintenanceAuthority();
    const grant = authority.current();
    expect(authority.permits(grant)).toBe(true);
    const write = authority.request(
      windowFor(1),
      { action, installationId: "desktop", revision: 2, enabled: false },
      async () => {
        expect(authority.permits(grant)).toBe(false);
        return snapshot;
      },
    );
    await write;
    expect(authority.permits(grant)).toBe(false);
    expect(authority.permits(authority.current())).toBe(true);
  },
);
it("leases a notice to one window and replays after an unacknowledged crash", async () => {
  let now = 0;
  const authority = maintenanceAuthority(() => now);
  const poll = (id: number) =>
    authority.request(windowFor(id), { action: "snapshot" }, async () => snapshot);
  const [a, b] = await Promise.all([poll(1), poll(2)]);
  expect(a?.notifications).toHaveLength(1);
  expect(b?.notifications).toHaveLength(0);
  now += 16000;
  expect((await poll(2))?.notifications).toHaveLength(1);
  const ack = vi.fn(async () => snapshot);
  expect(
    await authority.request(windowFor(1), { action: "ack", eventId: "notice" }, ack),
  ).toBeNull();
  expect(ack).not.toHaveBeenCalled();
});
it("rejects delayed presentation after focus or route changes and retires the nonce", async () => {
  const sender = windowFor(1);
  const authority = maintenanceAuthority();
  let saved: string | undefined;
  await authority.request(
    sender,
    { action: "present", incidentId: "incident", threadId: "a" },
    async (nonce) => {
      saved = nonce;

      sender.isFocused.mockReturnValue(false);
      expect(authority.confirm(nonce)).toBe(false);
      sender.isFocused.mockReturnValue(true);
      sender.getURL.mockReturnValue("chat-b");
      expect(authority.confirm(nonce)).toBe(false);
      return snapshot;
    },
  );
  sender.getURL.mockReturnValue("chat-a");
  expect(authority.confirm(saved)).toBe(false);
});

it("limits a focused repair decision to one confirmation within its lifetime", async () => {
  let now = 0;
  const authority = maintenanceAuthority(() => now);
  const sender = windowFor(4);
  const input = { action: "dismiss" as const, incidentId: "failure" };
  await authority.request(sender, input, async (nonce) => {
    expect(authority.confirm(nonce)).toBe(true);
    expect(authority.confirm(nonce)).toBe(false);
    return snapshot;
  });
  await authority.request(sender, input, async (nonce) => {
    now = 6000;
    expect(authority.confirm(nonce)).toBe(false);
    return snapshot;
  });
});

it("withdraws the current permission when an update command is saved or removed", async () => {
  const authority = maintenanceAuthority();
  const sender = windowFor(5);
  for (const input of [
    { action: "removeCommand" as const, installationId: "custom:one" },
    {
      action: "saveCommand" as const,
      revision: 1,
      installationId: null,
      name: "one",
      command: "true",
      program: null,
      website: null,
      automatic: true,
    },
  ]) {
    const before = authority.current();
    await authority.request(sender, input, async () => snapshot);
    expect(authority.permits(before)).toBe(false);
  }
});
