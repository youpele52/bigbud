import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import Path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { writeRuntimeState } from "@bigbud/shared/copilotRuntime.storage";
import { localCopilotRelease } from "../provider/Layers/Copilot/Runtime.discovery.ts";
import { inspectCopilotOwnedPartial, quarantineCopilotOwnedPartial } from "./partialCopilot.ts";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture(
  options: { readonly matching?: boolean; readonly liveOwner?: boolean } = {},
) {
  const root = await mkdtemp(Path.join(tmpdir(), "bigbud-copilot-partial-"));
  roots.push(root);
  const release = localCopilotRelease();
  const jobId = randomUUID();
  const pid = options.liveOwner ? process.pid : 2147483647;
  const version = options.matching === false ? "0.0.1" : release.version;
  const staging = Path.join(root, ".staging");
  const directory = Path.join(staging, `${pid}-${randomUUID()}`);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeRuntimeState(root, ".job.json", {
    pid,
    job: {
      operation: "install",
      id: jobId,
      phase: "downloading",
      version,
      transferredBytes: 16,
      totalBytes: release.archiveBytes,
      error: null,
    },
  });
  await writeFile(
    Path.join(directory, ".bigbud-partial.json"),
    JSON.stringify({
      kind: "bigbud.copilot.partial.v1",
      jobId,
      pid,
      version,
      target: release.target,
      integrity: release.integrity,
      archiveBytes: release.archiveBytes,
    }),
    { mode: 0o600 },
  );
  await writeFile(Path.join(directory, "runtime.tgz"), Buffer.from("fixture partial"));
  await writeFile(Path.join(root, "auth"), "preserve me");
  return { root, jobId, directory };
}

describe("managed Copilot partial quarantine", () => {
  it("quarantines only a persistently owned archive from the dead failed job", async () => {
    const { root, jobId, directory } = await fixture();
    const partial = await inspectCopilotOwnedPartial(jobId, root);
    expect(partial).toEqual({
      receiptId: expect.stringMatching(/^copilot-partial-[a-f0-9]{48}$/),
      jobId,
      version: localCopilotRelease().version,
    });
    const outcome = await quarantineCopilotOwnedPartial({
      authorize: async () => true,
      jobId,
      receiptId: partial!.receiptId,
      root,
    });
    expect(outcome).toEqual({ state: "quarantined", receiptId: partial!.receiptId });
    expect(await readdir(directory)).toEqual([
      ".bigbud-partial.json",
      expect.stringMatching(/^\.quarantined-[0-9a-f-]+\.partial$/),
    ]);
    expect(await readFile(Path.join(root, "auth"), "utf8")).toBe("preserve me");
    expect(await inspectCopilotOwnedPartial(jobId, root)).toBeUndefined();
  });

  it("rejects revoked authorization and a replaced archive even for the same job", async () => {
    const { root, jobId, directory } = await fixture();
    const partial = await inspectCopilotOwnedPartial(jobId, root);
    const input = { root, jobId, receiptId: partial!.receiptId };
    expect(await quarantineCopilotOwnedPartial({ ...input, authorize: async () => false })).toEqual(
      { state: "rejected" },
    );
    await writeFile(Path.join(directory, "runtime.tgz"), "different bytes");
    expect(await quarantineCopilotOwnedPartial({ ...input, authorize: async () => true })).toEqual({
      state: "rejected",
    });
  });

  it("rejects a stale candidate version, a live owner, and an unbound receipt", async () => {
    const stale = await fixture({ matching: false });
    expect(await inspectCopilotOwnedPartial(stale.jobId, stale.root)).toBeUndefined();

    const live = await fixture({ liveOwner: true });
    expect(await inspectCopilotOwnedPartial(live.jobId, live.root)).toBeUndefined();

    const owned = await fixture();
    await expect(
      quarantineCopilotOwnedPartial({
        authorize: async () => true,
        jobId: owned.jobId,
        receiptId: "copilot-partial:foreign",
        root: owned.root,
      }),
    ).resolves.toEqual({ state: "rejected" });
    expect(await readdir(owned.directory)).toContain("runtime.tgz");
  });
});
