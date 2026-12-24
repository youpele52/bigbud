import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { createDesktopUpdateLaunchReceiptStore } from "./updateLaunchReceipt";

const directories: string[] = [];

async function makeStore() {
  const directory = await mkdtemp(join(tmpdir(), "bigbud-update-receipt-"));
  directories.push(directory);
  return {
    directory,
    store: createDesktopUpdateLaunchReceiptStore(join(directory, "receipt.json")),
  };
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

describe("desktop update launch receipts", () => {
  it("persists an attempt before handoff and reconciles the observed expected version", async () => {
    const { directory, store } = await makeStore();
    const pending = await store.begin("1.0.0", "1.1.0", "job-1", "stable");

    expect(JSON.parse(await readFile(join(directory, "receipt.json"), "utf8"))).toEqual(pending);
    expect(await store.reconcile("1.1.0", "stable")).toMatchObject({
      id: pending.id,
      outcome: "installed",
      observedVersion: "1.1.0",
      reportedAt: null,
    });
  });

  it("records a failed launch when the old version starts and only replaces it after delivery", async () => {
    const { store } = await makeStore();
    const pending = await store.begin("1.0.0", "1.1.0", "job-1", "stable");
    const failed = await store.reconcile("1.0.0", "stable");

    expect(failed).toMatchObject({ id: pending.id, outcome: "failed", observedVersion: "1.0.0" });
    await expect(store.begin("1.0.0", "1.2.0", "job-2", "stable")).rejects.toThrow(
      "awaiting reconciliation or delivery",
    );
    await store.acknowledge(pending.id);
    expect(await store.begin("1.0.0", "1.2.0", "job-2", "stable")).toMatchObject({
      outcome: "pending",
    });
  });

  it("treats a version match on the wrong release channel as a failed handoff", async () => {
    const { store } = await makeStore();
    await store.begin("1.0.0", "1.1.0", "job-beta", "beta");

    expect(await store.reconcile("1.1.0", "stable")).toMatchObject({
      outcome: "failed",
      error: expect.stringContaining("release channel"),
    });
  });

  it("keeps a failed handoff locally until the report is acknowledged", async () => {
    const { store } = await makeStore();
    const pending = await store.begin("2.0.0", "2.1.0", "job-3", "stable");

    expect(await store.fail(pending.id)).toMatchObject({
      outcome: "failed",
      error: "The desktop update handoff failed; verify the installed version manually.",
      reportedAt: null,
    });
    expect(await store.read()).toMatchObject({
      id: pending.id,
      outcome: "failed",
      reportedAt: null,
    });
    await store.acknowledge(pending.id);
    expect(await store.read()).toMatchObject({ id: pending.id, reportedAt: expect.any(String) });
  });
});
