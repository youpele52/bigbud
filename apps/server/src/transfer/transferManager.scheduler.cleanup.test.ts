import { describe, expect, it, vi } from "vitest";

import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";
import type { TransferExecutionRow } from "./transferJournal.ts";
import { removeOwnedTransferFiles } from "./transferManager.scheduler.helpers.ts";

const targetId = "target-a";
const pausedId = "22".repeat(16);
const runningId = "33".repeat(16);
const finishedId = "44".repeat(16);
const orphanId = "66".repeat(16);

function row(transferId: string): TransferExecutionRow {
  return {
    transferId,
    direction: "upload",
    kind: "agent",
    state: "paused",
    sourceTargetId: null,
    sourceRoot: "/tmp",
    sourcePaths: ["/tmp/source.txt"],
    destinationTargetId: targetId,
    destinationRoot: "/workspace",
    destinationRelative: "destination",
    placement: "tree",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  };
}

function snapshot(transferId: string, state: TransferSnapshot["state"]): TransferSnapshot {
  return {
    transferId,
    state,
    bytesDone: 0,
    bytesTotal: 0,
    filesDone: 0,
    filesTotal: 0,
    savedByDelta: 0,
    warnings: [],
    published: [],
  };
}

describe("owned transfer file cleanup", () => {
  it("preserves live stages while removing finished owned stages", async () => {
    const queued = new Set([pausedId, runningId, finishedId]);
    const removeStage = vi.fn(async (_transferId: string) => true);
    const dependencies = {
      listJobs: async () => [row(pausedId), row(runningId), row(finishedId)],
      list: async () => [
        snapshot(pausedId, "paused"),
        snapshot(runningId, "running"),
        snapshot(finishedId, "done"),
      ],
      listCleanup: async () => [...queued],
      removeCleanup: async (_target: string, transferId: string) => {
        queued.delete(transferId);
      },
      cleanupStage: async (spec: { transferId: string }) => removeStage(spec.transferId),
    };

    await removeOwnedTransferFiles(dependencies, targetId, {} as never);

    expect(removeStage).toHaveBeenCalledExactlyOnceWith(finishedId);
    expect([...queued]).toEqual([pausedId, runningId]);
  });

  it("selects only the finished tree receiver on this target without a queued cleanup row", async () => {
    const rows = [
      row(finishedId),
      { ...row(pausedId), placement: "terminalStaging" as const },
      { ...row(runningId), kind: "directSsh" as const },
      { ...row(orphanId), destinationTargetId: "other" },
    ];
    const cleanupStage = vi.fn(async () => true);
    const removeCleanup = vi.fn();
    const proxy = {} as never;
    await removeOwnedTransferFiles(
      {
        listJobs: async () => rows,
        list: async () => rows.map((job) => snapshot(job.transferId, "done")),
        listCleanup: async () => [],
        cleanupStage,
        removeCleanup,
      },
      targetId,
      proxy,
    );
    expect(cleanupStage).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ transferId: finishedId }),
      proxy,
      true,
    );
    expect(removeCleanup).not.toHaveBeenCalled();
  });

  it("does not remove cleanup entries without a proven owned job row", async () => {
    const removeStage = vi.fn(async (_transferId: string) => true);
    const dependencies = {
      listJobs: async () => [],
      list: async () => [],
      listCleanup: async () => [orphanId],
      removeCleanup: vi.fn(async () => undefined),
      cleanupStage: async (spec: { transferId: string }) => removeStage(spec.transferId),
    };

    await expect(removeOwnedTransferFiles(dependencies, targetId, {} as never)).rejects.toThrow(
      "Some owned transfer files could not be safely removed.",
    );
    expect(removeStage).not.toHaveBeenCalled();
    expect(dependencies.removeCleanup).not.toHaveBeenCalled();
  });
});
