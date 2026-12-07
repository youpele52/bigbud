import { beforeEach, describe, expect, it, vi } from "vitest";

const transferTerminalDrop = vi.hoisted(() => vi.fn());

vi.mock("../transfers/terminalDrop", () => ({ transferTerminalDrop }));

import {
  REMOTE_TO_LOCAL_TERMINAL_REFUSAL,
  REMOTE_TO_REMOTE_REFUSAL,
} from "../transfers/transferDrop.logic";
import { routeTerminalDropTransfer } from "./TerminalViewport.drop.transfer";

const emptyItems = [] as unknown as DataTransferItemList;
const remoteTarget = {
  dropped: [{ path: "/tmp/file", origin: "native" as const, file: new File(["x"], "file") }],
  targetId: "ssh:remote-a",
  workspaceRoot: "/workspace/project",
  dataTransferItems: emptyItems,
  hasDesktopBridge: true,
  deliverPaths: vi.fn(),
  notice: vi.fn(),
};

describe("routeTerminalDropTransfer", () => {
  beforeEach(() => {
    transferTerminalDrop.mockReset();
    transferTerminalDrop.mockResolvedValue([]);
    remoteTarget.deliverPaths.mockClear();
    remoteTarget.notice.mockClear();
  });

  it("routes a large native file dropped on a remote terminal to transfer staging", () => {
    const file = new File([new Uint8Array(10 * 1024 * 1024 + 1)], "large.bin");
    const input = { ...remoteTarget, dropped: [{ path: "", origin: "native" as const, file }] };

    expect(routeTerminalDropTransfer(input)).toBe(true);
    expect(transferTerminalDrop).toHaveBeenCalledWith({
      executionTargetId: "ssh:remote-a",
      workspaceRoot: "/workspace/project",
    });
    expect(input.deliverPaths).toHaveBeenCalledOnce();
  });

  it("does not intercept a small-file drop", () => {
    expect(routeTerminalDropTransfer(remoteTarget)).toBe(false);
    expect(transferTerminalDrop).not.toHaveBeenCalled();
    expect(remoteTarget.deliverPaths).not.toHaveBeenCalled();
  });

  it("leaves a Files panel entry from the terminal's own host to be pasted as a path", () => {
    const folderItem = { kind: "file", webkitGetAsEntry: () => ({ isDirectory: true }) };
    for (const dataTransferItems of [emptyItems, [folderItem] as unknown as DataTransferItemList]) {
      const input = {
        ...remoteTarget,
        dataTransferItems,
        dropped: [
          { path: "/remote/dir", origin: "internal" as const, executionTargetId: "ssh:remote-a" },
        ],
      };
      expect(routeTerminalDropTransfer(input)).toBe(false);
    }
    expect(remoteTarget.notice).not.toHaveBeenCalled();
    expect(transferTerminalDrop).not.toHaveBeenCalled();
  });

  it("still routes a native folder dropped on a remote terminal to transfer staging", () => {
    const folderItem = { kind: "file", webkitGetAsEntry: () => ({ isDirectory: true }) };
    const input = {
      ...remoteTarget,
      dataTransferItems: [folderItem] as unknown as DataTransferItemList,
    };
    expect(routeTerminalDropTransfer(input)).toBe(true);
    expect(transferTerminalDrop).toHaveBeenCalledOnce();
  });

  it("refuses a drop between different remote execution targets", () => {
    const input = {
      ...remoteTarget,
      dropped: [
        { path: "/remote/file", origin: "internal" as const, executionTargetId: "ssh:other" },
      ],
    };

    expect(routeTerminalDropTransfer(input)).toBe(true);
    expect(input.notice).toHaveBeenCalledWith(REMOTE_TO_REMOTE_REFUSAL);
    expect(transferTerminalDrop).not.toHaveBeenCalled();
  });

  it.each([undefined, "local"])(
    "says a remote entry cannot be used in the local terminal %s",
    (targetId) => {
      const input = {
        ...remoteTarget,
        targetId,
        dropped: [
          { path: "/remote/file", origin: "internal" as const, executionTargetId: "ssh:other" },
        ],
      };

      expect(routeTerminalDropTransfer(input)).toBe(true);
      expect(input.notice).toHaveBeenCalledExactlyOnceWith(REMOTE_TO_LOCAL_TERMINAL_REFUSAL);
      expect(REMOTE_TO_LOCAL_TERMINAL_REFUSAL).toBe(
        "This item is on a remote host, so its path can't be used in a local terminal. Download it first.",
      );
      expect(transferTerminalDrop).not.toHaveBeenCalled();
    },
  );
});
