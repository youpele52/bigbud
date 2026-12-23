import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import Path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CopilotRuntimeJob } from "@bigbud/contracts/server/copilotRuntime";
import { copilotRuntimeRequest } from "./Runtime.service.ts";
import { readCopilotJob } from "./Runtime.jobs.ts";
import { readRuntimeState, writeRuntimeState } from "@bigbud/shared/copilotRuntime.storage";

vi.mock("./Runtime.discovery.ts", async (original) => ({
  ...(await original<typeof import("./Runtime.discovery.ts")>()),
  discoverCopilotRuntime: async () => ({
    available: true,
    source: "managed",
    path: "/existing/copilot",
    version: "1.0.129",
    installedSizeBytes: null,
    error: null,
  }),
}));

const ENABLED = { binaryPath: "copilot", enabled: true };
const ID = "6f1c2b9e-4d3a-4f5e-9a1b-2c3d4e5f6a7b";
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function rootWith(phase: CopilotRuntimeJob["phase"]) {
  const root = await mkdtemp(Path.join(tmpdir(), "copilot-dismiss-"));
  roots.push(root);
  const job: CopilotRuntimeJob = {
    operation: "install",
    id: ID,
    phase,
    version: "1.0.129",
    transferredBytes: 0,
    totalBytes: 0,
    error: phase === "error" ? "failed" : null,
  };
  // A live owner other than this process keeps a busy job busy instead of reading as interrupted.
  await writeRuntimeState(root, ".job.json", { pid: process.ppid, job });
  return root;
}
const request = (root: string, jobId?: string) =>
  copilotRuntimeRequest(
    jobId ? { action: "acknowledge", jobId } : { action: "status" },
    ENABLED,
    root,
  );

describe("dismissing a finished Copilot runtime job", () => {
  it.each(["installed", "uninstalled", "error", "cancelled"] as const)(
    "keeps a dismissed %s job hidden from later status reads",
    async (phase) => {
      const root = await rootWith(phase);
      expect((await request(root)).job?.id).toBe(ID);
      const dismissed = await request(root, ID);
      expect(dismissed.error).toBeNull();
      expect(dismissed.job).toBeNull();
      // A fresh status read (a reload or restart) still hides it; Maintenance still sees it.
      expect((await request(root)).job).toBeNull();
      expect((await readCopilotJob(root))?.id).toBe(ID);
    },
  );

  it("refuses to dismiss another job or a running one and leaves the record unchanged", async () => {
    const failed = await rootWith("error");
    expect((await request(failed, "another-job")).error).toContain("finished Copilot runtime");
    expect((await request(failed)).job?.id).toBe(ID);
    const running = await rootWith("downloading");
    expect((await request(running, ID)).error).toContain("finished Copilot runtime");
    expect((await request(running)).job?.phase).toBe("downloading");
    for (const root of [failed, running])
      expect(await readRuntimeState(root, ".job.json")).not.toHaveProperty("dismissed");
  });
});
