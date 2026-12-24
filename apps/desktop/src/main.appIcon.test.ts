import { appIconAsset, appIcons, type AppIcon } from "@bigbud/shared/appIcon";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { DesktopPreferencesStore } from "./window/desktopPreferences";
const mocks = vi.hoisted(() => ({
  dock: vi.fn(),
  created: vi.fn(),
  handle: vi.fn(),
  win: { isDestroyed: () => false, setIcon: vi.fn(), webContents: { send: vi.fn() } },
}));
vi.mock("electron", () => ({
  app: { isPackaged: true, dock: { setIcon: mocks.dock }, on: mocks.created },
  BrowserWindow: { getAllWindows: () => [mocks.win] },
  powerMonitor: { on: vi.fn() },
}));
vi.mock("./window/ipcAuthorization", () => ({
  authorizedOn: vi.fn(),
  authorizedHandle: mocks.handle,
  BROAD_RENDERER_ROLES: [],
}));
vi.mock("./window/menuManager", () => ({ resolveResourcePath: (name: string) => name }));
import { app } from "electron";
import { broadRendererWindows } from "./window/rendererWindows";
vi.mock("./window/rendererWindows", () => ({ broadRendererWindows: vi.fn(() => [mocks.win]) }));
import { installAppIcon } from "./main.appIcon";
afterEach(() => {
  Object.assign(app, { isPackaged: true });
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.useRealTimers();
});
function start(platform: NodeJS.Platform, icon: string) {
  Object.assign(app, { isPackaged: platform === "darwin" });
  vi.useFakeTimers();
  vi.stubGlobal("process", Object.create(process, { platform: { value: platform } }));
  const store = { get: () => ({ appIcon: { icon, seasonal: false } }), update: vi.fn() };
  installAppIcon(false, store as unknown as DesktopPreferencesStore);
  return (next: string) => mocks.handle.mock.calls[0]![2]({}, { icon: next, seasonal: false });
}
it("leaves packaged Dock alone at launch but explicitly restores Classic", () => {
  const choose = start("darwin", "classic");
  expect(mocks.dock).not.toHaveBeenCalled();
  choose("gift");
  expect(mocks.dock).toHaveBeenCalledWith(expect.stringContaining("gift.png"));
  choose("classic");
  expect(mocks.dock).toHaveBeenLastCalledWith(expect.stringContaining("classic.png"));
});
it.each(["win32", "linux"] as const)(
  "sets saved, live and future window icons on %s",
  (platform) => {
    const choose = start(platform, "silent");
    expect(mocks.win.setIcon).toHaveBeenCalledWith(expect.stringContaining("silent.png"));
    choose("gift");
    expect(mocks.win.setIcon).toHaveBeenLastCalledWith(expect.stringContaining("gift.png"));
    const win = { ...mocks.win, setIcon: vi.fn() };
    mocks.created.mock.calls[0]![1]({}, win);
    expect(win.setIcon).toHaveBeenCalledWith(expect.stringContaining("gift.png"));
  },
);

it("ships PNGs for every selectable icon", () => {
  for (const icon of Object.keys(appIcons)) {
    const png = readFileSync(join(__dirname, "../../../assets", appIconAsset(icon as AppIcon)));
    expect(png.toString("hex", 0, 8)).toBe("89504e470d0a1a0a");
  }
});
it("retries a failed window update on refresh", () => {
  const choose = start("win32", "classic");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    mocks.win.setIcon.mockImplementationOnce(() => {
      throw new Error("temporarily unavailable");
    });
    choose("gift");
    vi.advanceTimersByTime(60000);
    expect(mocks.win.setIcon).toHaveBeenCalledTimes(3);
    expect(mocks.win.setIcon).toHaveBeenLastCalledWith(expect.stringContaining("gift.png"));
  } finally {
    warn.mockRestore();
  }
});

it("only notifies eligible renderers and continues after one closes", () => {
  const choose = start("darwin", "classic");
  const send = vi.fn();
  const closing = {
    webContents: {
      send() {
        throw new Error("closed");
      },
    },
  };
  vi.mocked(broadRendererWindows).mockReturnValueOnce([
    closing,
    { webContents: { send } },
  ] as unknown as ReturnType<typeof broadRendererWindows>);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    expect(choose("snowy")).toBe(true);
    expect(send).toHaveBeenCalledWith("desktop:app-icon", { icon: "snowy", seasonal: false });
    expect(mocks.win.webContents.send).not.toHaveBeenCalled();
  } finally {
    warn.mockRestore();
  }
});
