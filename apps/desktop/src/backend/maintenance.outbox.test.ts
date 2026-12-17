import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { it, expect } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { updateOutbox } from "./maintenance.outbox";

it.skipIf(process.platform === "win32")(
  "uses private Unix permissions for the outbox directory and database",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "maintenance-spool-permissions-"));
    try {
      const maintenance = join(dir, "maintenance");
      mkdirSync(maintenance);
      chmodSync(maintenance, 0o777);
      const database = join(maintenance, "pending.sqlite");
      writeFileSync(database, "");
      chmodSync(database, 0o666);
      const outbox = updateOutbox(dir, async () => true);
      outbox.capture({ id: "private", timestamp: 1, version: "1", phase: "start", code: null });
      expect(lstatSync(maintenance).mode & 0o777).toBe(0o700);
      expect(lstatSync(join(maintenance, "pending.sqlite")).mode & 0o777).toBe(0o600);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

it.skipIf(process.platform === "win32")(
  "rejects symlinked outbox directories and database files",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "maintenance-spool-symlink-"));
    try {
      const outside = join(dir, "outside");
      mkdirSync(outside);
      symlinkSync(outside, join(dir, "maintenance"));
      expect(() =>
        updateOutbox(dir, async () => true).capture({
          id: "directory-link",
          timestamp: 1,
          version: "1",
          phase: "start",
          code: null,
        }),
      ).toThrow(/Invalid update outbox/);
      expect(lstatSync(outside).mode & 0o777).not.toBe(0o700);

      const fileRoot = join(dir, "file-root");
      const maintenance = join(fileRoot, "maintenance");
      mkdirSync(maintenance, { recursive: true });
      const target = join(dir, "outside.sqlite");
      writeFileSync(target, "do not open");
      symlinkSync(target, join(maintenance, "pending.sqlite"));
      expect(() =>
        updateOutbox(fileRoot, async () => true).capture({
          id: "file-link",
          timestamp: 1,
          version: "1",
          phase: "start",
          code: null,
        }),
      ).toThrow(/Invalid update spool/);
      expect(lstatSync(target).isFile()).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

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
