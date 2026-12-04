import { describe, expect, it } from "vitest";

import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";
import {
  nativeUploadRefreshPath,
  type NativeUploadRefreshTarget,
} from "./FilesPanel.nativeUploadRefresh";

const target: NativeUploadRefreshTarget = {
  transferId: "a".repeat(32),
  executionTargetId: "ssh:dev",
  workspaceRoot: "/srv/project",
  relativePath: "docs",
};

function snapshot(overrides: Partial<TransferSnapshot> = {}): TransferSnapshot {
  return {
    transferId: target.transferId,
    state: "running",
    direction: "upload",
    executionTargetId: target.executionTargetId,
    bytesDone: 0,
    bytesTotal: 10,
    filesDone: 0,
    filesTotal: 1,
    savedByDelta: 0,
    warnings: [],
    published: [],
    ...overrides,
  };
}

describe("native upload Files panel refresh targeting", () => {
  it("waits for terminal state and refreshes only the successful matching destination", () => {
    expect(
      nativeUploadRefreshPath({
        target,
        snapshot: snapshot(),
        activeExecutionTargetId: target.executionTargetId,
        activeWorkspaceRoot: target.workspaceRoot,
      }),
    ).toBeUndefined();

    expect(
      nativeUploadRefreshPath({
        target,
        snapshot: snapshot({ state: "doneWithWarnings" }),
        activeExecutionTargetId: target.executionTargetId,
        activeWorkspaceRoot: target.workspaceRoot,
      }),
    ).toBe("docs");
  });

  it("does not refresh failures or a pane on a different target or workspace", () => {
    expect(
      nativeUploadRefreshPath({
        target,
        snapshot: snapshot({ state: "failed" }),
        activeExecutionTargetId: target.executionTargetId,
        activeWorkspaceRoot: target.workspaceRoot,
      }),
    ).toBeNull();
    expect(
      nativeUploadRefreshPath({
        target,
        snapshot: snapshot({ state: "done" }),
        activeExecutionTargetId: "ssh:other",
        activeWorkspaceRoot: target.workspaceRoot,
      }),
    ).toBeNull();
    expect(
      nativeUploadRefreshPath({
        target,
        snapshot: snapshot({ state: "done" }),
        activeExecutionTargetId: target.executionTargetId,
        activeWorkspaceRoot: "/srv/other",
      }),
    ).toBeNull();
  });

  it("normalizes the root drop destination to the Files root", () => {
    expect(
      nativeUploadRefreshPath({
        target: { ...target, relativePath: "." },
        snapshot: snapshot({ state: "done" }),
        activeExecutionTargetId: target.executionTargetId,
        activeWorkspaceRoot: target.workspaceRoot,
      }),
    ).toBe("");
  });
});
