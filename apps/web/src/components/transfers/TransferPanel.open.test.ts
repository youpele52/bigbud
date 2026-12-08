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
  preview: vi.fn(),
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
vi.mock("~/lib/workspacePreviewAccess", () => ({ openWorkspacePreviewTab: mocks.preview }));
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
    vi.stubGlobal("window", {
      location: { origin: "http://localhost" },
      desktopBridge: { openPath: vi.fn() },
    });
    mocks.projects.mockReturnValue([]);
    mocks.system.mockResolvedValue({ kind: "opened" });
  });

  it.each(["photo.png", "report.pdf", "page.html"])(
    "opens downloaded %s in Browser",
    async (name) => {
      await openCompletedTransferItem(download, `/Downloads/${name}`, "file");
      expect(mocks.preview).toHaveBeenCalledOnce();
      const previewUrl = new URL(mocks.preview.mock.calls[0]![0].url, "http://localhost");
      expect(previewUrl.searchParams.get("cwd")).toBe("/Downloads");
      expect(previewUrl.searchParams.get("relativePath")).toBe(name);
      expect(mocks.system).not.toHaveBeenCalled();
      expect(mocks.verify).not.toHaveBeenCalled();
    },
  );

  it("opens downloaded files in Files and directories there without using the desktop shell", async () => {
    await openCompletedTransferItem(download, "/Downloads/saved.md", "file");
    expect(mocks.file).toHaveBeenCalledExactlyOnceWith("saved.md", null, "/Downloads", "local");
    await openCompletedTransferItem(download, "/Downloads/folder", "directory");
    expect(mocks.folder).toHaveBeenCalledExactlyOnceWith("folder", "/Downloads", "local");
    expect(mocks.system).not.toHaveBeenCalled();
  });

  it("uses the safe system default only for unsupported local file types", async () => {
    await openCompletedTransferItem(download, "/Downloads/archive.zip", "file");
    expect(mocks.system).toHaveBeenCalledExactlyOnceWith("/Downloads/archive.zip");
    expect(mocks.file).not.toHaveBeenCalled();
  });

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
    await openCompletedTransferItem(download, "/srv/downloads/archive.zip", "file");
    expect(mocks.system).not.toHaveBeenCalled();
    expect(mocks.file).toHaveBeenCalledOnce();
    expect(mocks.toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "bigbud can't open this file type yet" }),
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

  it("uses Browser preview for a verified remote image", async () => {
    mocks.projects.mockReturnValue([
      { cwd: "/srv/project", workspaceExecutionTargetId: "ssh:dev" },
    ]);
    mocks.verify.mockImplementation(async ({ onVerified }) => {
      await onVerified();
      return true;
    });
    await openCompletedTransferItem(remote, "/srv/project/photo.png", "file");
    expect(mocks.preview).toHaveBeenCalledOnce();
    const previewUrl = new URL(mocks.preview.mock.calls[0]![0].url, "http://localhost");
    expect(previewUrl.searchParams.get("cwd")).toBe("/srv/project");
    expect(previewUrl.searchParams.get("relativePath")).toBe("photo.png");
    expect(previewUrl.searchParams.get("executionTargetId")).toBe("ssh:dev");
    expect(mocks.system).not.toHaveBeenCalled();
    expect(mocks.file).not.toHaveBeenCalled();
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

  it("preserves literal names when opening Browser previews", async () => {
    await openCompletedTransferItem(download, "/Downloads/report:42.pdf", "file");
    const previewUrl = new URL(mocks.preview.mock.calls[0]![0].url, "http://localhost");
    expect(previewUrl.searchParams.get("relativePath")).toBe("report:42.pdf");
  });

  it("resolves legacy dotted directories before deciding whether the type is unsupported", async () => {
    mocks.list.mockResolvedValue({ entries: [{ path: "archive.zip", kind: "directory" }] });
    await openCompletedTransferItem(download, "/Downloads/archive.zip", undefined);
    expect(mocks.folder).toHaveBeenCalledExactlyOnceWith("archive.zip", "/Downloads", "local");
    expect(mocks.system).not.toHaveBeenCalled();
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it("rejects traversal before looking up or opening a published path", async () => {
    await openCompletedTransferItem(remote, "/srv/project/../escape.zip", "file");
    expect(mocks.verify).not.toHaveBeenCalled();
    expect(mocks.list).not.toHaveBeenCalled();
    expect(mocks.system).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
  });

  it("shows the existing notice for unsupported SSH and bound-backend files", async () => {
    mocks.verify.mockImplementation(async ({ onVerified }) => {
      await onVerified();
      return true;
    });
    await openCompletedTransferItem(remote, "/srv/project/archive.zip", "file");
    expect(mocks.system).not.toHaveBeenCalled();
    expect(mocks.file).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "bigbud can't open this file type yet" }),
    );

    mocks.bound.mockReturnValue(true);
    await openCompletedTransferItem(download, "/srv/downloads/archive.zip", "file");
    expect(mocks.system).not.toHaveBeenCalled();
    expect(mocks.file).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: "bigbud can't open this file type yet" }),
    );
  });

  it("does not guess where a legacy item belongs when direction is missing", async () => {
    await openCompletedTransferItem({ executionTargetId: "ssh:dev" }, "/srv/report.txt", "file");
    expect(mocks.verify).not.toHaveBeenCalled();
    expect(mocks.system).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
  });
});
