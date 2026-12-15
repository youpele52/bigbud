import { it, expect } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { updateOutbox } from "./maintenance.outbox";

it("keeps unacknowledged observations across process ownership changes, then drains in order", async () => {
  const dir = await mkdtemp(join(tmpdir(), "maintenance-spool-"));
  try {
    const offline = updateOutbox(dir, async () => false);
    const entry = { id: "a", timestamp: 1, version: "1.2.3", phase: "start" as const, code: null };
    offline.capture(entry);
    offline.capture(entry);
    offline.capture({ ...entry, id: "b", phase: "staged" });
    await offline.flush();
    const received: string[] = [];
    const connected = updateOutbox(dir, async (item) => {
      received.push(item.id);
      return true;
    });
    await Promise.all([connected.flush(), connected.flush()]);
    await connected.flush();
    expect(received).toEqual(["a", "b"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
