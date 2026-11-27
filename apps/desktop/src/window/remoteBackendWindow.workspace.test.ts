import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ ipcMain: { handle: vi.fn(), removeHandler: vi.fn() } }));

import { desktopIpcChannels } from "../main.channels";
import { createRemoteBackendWindows, parseRemoteBackendWorkspacePath } from "./remoteBackendWindow";

function harness() {
  const made: Array<Readonly<Record<string, string>>> = [];
  const sent: Array<[string, string]> = [];
  const makeWindow = vi.fn((params: Readonly<Record<string, string>>) => {
    made.push(params);
    return {
      webContents: {
        id: made.length,
        session: { webRequest: { onBeforeSendHeaders: vi.fn() } },
        send: (channel: string, value: string) => sent.push([channel, value]),
      },
      isDestroyed: () => false,
      isMinimized: () => false,
      restore: vi.fn(),
      show: vi.fn(),
      focus: vi.fn(),
      once: vi.fn(),
    } as never;
  });
  const windows = createRemoteBackendWindows({ makeWindow, registry: { register: vi.fn() } });
  return { windows, made, sent };
}

describe("remote backend window workspace path", () => {
  it("opens a new window on the folder as a query value", () => {
    const { windows, made } = harness();
    const path = "/srv/my app/$(rm -rf ~)";
    expect(windows.open("vps-1", { workspacePath: path })).toEqual({ status: "opened" });
    // Data only: the exact string reaches the URL builder, which encodes it.
    expect(made).toEqual([{ backend: "vps-1", workspace: path }]);
  });

  it("sends the folder to an already open window instead of reopening it", () => {
    const { windows, made, sent } = harness();
    windows.open("vps-1");
    windows.open("vps-1", { workspacePath: "/srv/app" });
    windows.open("vps-1", {});
    expect(made).toEqual([{ backend: "vps-1" }]);
    expect(sent).toEqual([[desktopIpcChannels.remoteBackendWorkspaceRequest, "/srv/app"]]);
  });

  it.each([
    "relative/path",
    "/srv/../etc",
    "/srv/./app",
    "/srv/app\n",
    "/srv/\u0000x",
    `/${"a".repeat(4096)}`,
    42,
  ])("refuses an invalid folder without opening a window: %s", (workspacePath) => {
    const { windows, made } = harness();
    expect(windows.open("vps-1", { workspacePath })).toEqual({
      status: "unavailable",
      reason: "invalid-workspace-path",
    });
    expect(windows.open("vps-1", "not-an-object")).toEqual({
      status: "unavailable",
      reason: "invalid-workspace-path",
    });
    expect(made).toEqual([]);
  });

  it("accepts ordinary absolute folders", () => {
    expect(parseRemoteBackendWorkspacePath("/")).toBe("/");
    expect(parseRemoteBackendWorkspacePath("/home/dev/proj-1.2")).toBe("/home/dev/proj-1.2");
    expect(parseRemoteBackendWorkspacePath("/home/dev/..hidden")).toBe("/home/dev/..hidden");
  });
});
