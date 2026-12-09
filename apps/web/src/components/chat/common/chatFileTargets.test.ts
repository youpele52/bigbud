import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  beginAccess: vi.fn(),
  openPath: vi.fn(),
  resolvePathKind: vi.fn(),
}));

vi.mock("../../../hooks/useRemoteExecutionAccessGate.verified", () => ({
  beginVerifiedRemoteExecutionTargetAccess: mocks.beginAccess,
}));
vi.mock("../../../stores/files/filesPanel.open", () => ({
  openPathFromChat: mocks.openPath,
  resolvePathKindFromWorkspace: mocks.resolvePathKind,
}));

import { openChatFileTarget } from "./chatFileTargets";

afterEach(() => {
  mocks.beginAccess.mockReset();
  mocks.openPath.mockReset();
  mocks.resolvePathKind.mockReset();
});

describe("openChatFileTarget", () => {
  it("opens a remote folder only after the verified-access callback runs", async () => {
    let continueOpen: (() => Promise<void>) | undefined;
    mocks.beginAccess.mockImplementation(async (input: { onVerified: () => Promise<void> }) => {
      continueOpen = input.onVerified;
      return false;
    });
    mocks.resolvePathKind.mockResolvedValue("directory");

    openChatFileTarget("/srv/app/docs/", "/srv/app", "directory", "ssh:host=box");

    expect(mocks.beginAccess).toHaveBeenCalledWith({
      executionTargetId: "ssh:host=box",
      cwd: "/srv/app",
      onVerified: expect.any(Function),
    });
    expect(mocks.openPath).not.toHaveBeenCalled();

    await continueOpen?.();
    expect(mocks.resolvePathKind).toHaveBeenCalledExactlyOnceWith(
      "/srv/app/docs/",
      "/srv/app",
      "ssh:host=box",
      "directory",
      { requireMatch: true },
    );
    expect(mocks.openPath).toHaveBeenCalledExactlyOnceWith(
      "/srv/app/docs/",
      "/srv/app",
      "directory",
      "ssh:host=box",
    );
  });

  it("resolves an ambiguous extensioned folder before opening it from chat", async () => {
    mocks.beginAccess.mockImplementation(async ({ onVerified }) => onVerified());
    mocks.resolvePathKind.mockResolvedValue("directory");

    openChatFileTarget("/repo/bigbud", "/repo", "file", "local");

    await vi.waitFor(() => expect(mocks.openPath).toHaveBeenCalledOnce());
    expect(mocks.resolvePathKind).toHaveBeenCalledExactlyOnceWith(
      "/repo/bigbud",
      "/repo",
      "local",
      "file",
      { requireMatch: true },
    );
    expect(mocks.openPath).toHaveBeenCalledWith("/repo/bigbud", "/repo", "directory", "local");
  });

  it("does not attempt a file preview when workspace kind cannot be confirmed", async () => {
    mocks.beginAccess.mockImplementation(async ({ onVerified }) => onVerified());
    mocks.resolvePathKind.mockResolvedValue(undefined);

    openChatFileTarget("/repo/missing", "/repo", "file", "local");

    await vi.waitFor(() => expect(mocks.resolvePathKind).toHaveBeenCalledOnce());
    expect(mocks.openPath).not.toHaveBeenCalled();
  });

  it("does not trigger external fallback when workspace inspection is unknown", async () => {
    mocks.beginAccess.mockImplementation(async ({ onVerified }) => onVerified());
    const onMissing = vi.fn();
    mocks.resolvePathKind.mockResolvedValue(undefined);

    openChatFileTarget("/repo/settings", "/repo", "file", "local", onMissing);

    await vi.waitFor(() => expect(mocks.resolvePathKind).toHaveBeenCalledOnce());
    expect(onMissing).not.toHaveBeenCalled();
    expect(mocks.openPath).not.toHaveBeenCalled();
  });

  it("falls back to normal navigation when a bare link is not a workspace entry", async () => {
    mocks.beginAccess.mockImplementation(async ({ onVerified }) => onVerified());
    const onMissing = vi.fn();
    mocks.resolvePathKind.mockResolvedValue("missing");
    openChatFileTarget("/repo/settings", "/repo", "file", "local", onMissing);
    await vi.waitFor(() => expect(onMissing).toHaveBeenCalledOnce());
    expect(mocks.openPath).not.toHaveBeenCalled();
    expect(mocks.resolvePathKind).toHaveBeenCalledWith("/repo/settings", "/repo", "local", "file", {
      requireMatch: true,
    });
  });
});
