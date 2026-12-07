import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  verify: vi.fn(),
  system: vi.fn(),
  file: vi.fn(),
  folder: vi.fn(),
  toast: vi.fn(),
  bound: vi.fn(),
  projects: vi.fn(),
  list: vi.fn(),
}));
vi.mock("~/hooks/useRemoteExecutionAccessGate.verified", () => ({
  beginVerifiedRemoteExecutionTargetAccess: mocks.verify,
}));
vi.mock("~/lib/openSystemPath", async (original) => ({
  ...(await original<object>()),
  openWithSystemDefault: mocks.system,
}));
vi.mock("~/rpc/nativeApi", () => ({
  readNativeApi: () => ({ projects: { listDirectory: mocks.list } }),
}));
vi.mock("~/rpc/backendScope.state", () => ({ isBoundBackendWindow: mocks.bound }));
vi.mock("~/stores/files/filesPanel.coordinator", () => ({
  openDirectoryInFilesPanel: mocks.folder,
  openFileInFilesPanel: mocks.file,
}));
vi.mock("~/stores/main", () => ({
  useStore: { getState: () => ({ projects: mocks.projects() }) },
}));
vi.mock("../ui/toast", () => ({ toastManager: { add: mocks.toast } }));

import { openCompletedTransferItem } from "./TransferPanel.open";

const remote = { direction: "upload", executionTargetId: "ssh:dev" } as const;
const download = { direction: "download", executionTargetId: "ssh:dev" } as const;

describe("open completed transfer items", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal("window", { desktopBridge: { openPath: vi.fn() } });
    mocks.projects.mockReturnValue([]);
    mocks.system.mockResolvedValue({ kind: "opened" });
  });

  it.each(["file", "directory"] as const)(
    "opens a downloaded %s on the desktop, not on its source host",
    async (kind) => {
      await openCompletedTransferItem(download, "/Downloads/saved", kind);
      expect(mocks.system).toHaveBeenCalledExactlyOnceWith("/Downloads/saved");
      expect(mocks.verify).not.toHaveBeenCalled();
    },
  );

  it("keeps a bound backend download off the desktop shell", async () => {
    mocks.bound.mockReturnValue(true);
    await openCompletedTransferItem(download, "/srv/downloads/notes.txt", "file");
    expect(mocks.system).not.toHaveBeenCalled();
    expect(mocks.file).toHaveBeenCalledExactlyOnceWith(
      "notes.txt",
      null,
      "/srv/downloads",
      "local",
    );
  });

  it("opens the literal remote filename in its project only after verification or sign-in", async () => {
    mocks.projects.mockReturnValue([
      { cwd: "/srv/project/sub", workspaceExecutionTargetId: "ssh:other" },
      { cwd: "/srv", workspaceExecutionTargetId: "ssh:dev" },
      { cwd: "/srv/project", workspaceExecutionTargetId: "ssh:dev" },
    ]);
    mocks.verify.mockResolvedValue(false);
    await openCompletedTransferItem(remote, "/srv/project/sub/report:42", "file");
    expect(mocks.file).not.toHaveBeenCalled();
    expect(mocks.verify.mock.calls[0]?.[0]).toMatchObject({ executionTargetId: "ssh:dev" });
    await mocks.verify.mock.calls[0]?.[0].onVerified();
    expect(mocks.file).toHaveBeenCalledExactlyOnceWith(
      "sub/report:42",
      null,
      "/srv/project",
      "ssh:dev",
    );
    expect(mocks.system).not.toHaveBeenCalled();
  });

  it("automatically opens a remote folder when verification succeeds", async () => {
    mocks.verify.mockImplementation(async ({ onVerified }) => {
      await onVerified();
      return true;
    });
    await openCompletedTransferItem(remote, "/srv/project/images", "directory");
    expect(mocks.folder).toHaveBeenCalledExactlyOnceWith("images", "/srv/project", "ssh:dev");
  });

  it("looks up a legacy item's real kind after remote verification", async () => {
    mocks.verify.mockImplementation(async ({ onVerified }) => {
      await onVerified();
      return true;
    });
    mocks.list.mockResolvedValue({ entries: [{ path: "data.v2", kind: "directory" }] });
    await openCompletedTransferItem(remote, "/srv/project/data.v2", undefined);
    expect(mocks.list).toHaveBeenCalledExactlyOnceWith({
      cwd: "/srv/project",
      executionTargetId: "ssh:dev",
    });
    expect(mocks.folder).toHaveBeenCalledExactlyOnceWith("data.v2", "/srv/project", "ssh:dev");
  });

  it("does not guess where a legacy item belongs when direction is missing", async () => {
    await openCompletedTransferItem({ executionTargetId: "ssh:dev" }, "/srv/report.txt", "file");
    expect(mocks.verify).not.toHaveBeenCalled();
    expect(mocks.system).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
  });
});
