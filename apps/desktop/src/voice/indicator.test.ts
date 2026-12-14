import { afterEach, describe, expect, it, vi } from "vitest";

const electron = vi.hoisted(() => ({
  BrowserWindow: vi.fn(),
  clipboard: { writeText: vi.fn() },
  dialog: { showMessageBox: vi.fn() },
  screen: {
    getCursorScreenPoint: vi.fn(() => ({ x: 10, y: 10 })),
    getDisplayNearestPoint: vi.fn(() => ({ workArea: { x: 0, y: 0, width: 800, height: 600 } })),
  },
}));
vi.mock("electron", () => electron);

import { Indicator } from "./indicator";

interface MockWindow {
  destroyed: boolean;
  height: number;
  handlers: Map<string, Array<(...args: unknown[]) => void>>;
  webContents: {
    executeJavaScript: ReturnType<typeof vi.fn>;
    on: ReturnType<typeof vi.fn>;
    setWindowOpenHandler: ReturnType<typeof vi.fn>;
  };
  isDestroyed: ReturnType<typeof vi.fn>;
  isVisible: ReturnType<typeof vi.fn>;
  loadURL: ReturnType<typeof vi.fn>;
  setAlwaysOnTop: ReturnType<typeof vi.fn>;
  setSize: ReturnType<typeof vi.fn>;
  setVisibleOnAllWorkspaces: ReturnType<typeof vi.fn>;
  showInactive: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
  getSize: ReturnType<typeof vi.fn>;
}

function createWindow(): MockWindow {
  const handlers = new Map<string, Array<(...args: unknown[]) => void>>();
  const window = {
    destroyed: false,
    height: 62,
    handlers,
    webContents: {
      executeJavaScript: vi.fn(() => Promise.resolve()),
      on: vi.fn(),
      setWindowOpenHandler: vi.fn(),
    },
    isDestroyed: vi.fn(() => window.destroyed),
    isVisible: vi.fn(() => true),
    loadURL: vi.fn(() => Promise.resolve()),
    setAlwaysOnTop: vi.fn(),
    setSize: vi.fn((_width: number, height: number) => {
      window.height = height;
    }),
    setVisibleOnAllWorkspaces: vi.fn(),
    showInactive: vi.fn(),
    destroy: vi.fn(() => {
      window.destroyed = true;
    }),
    on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
      const entries = handlers.get(event) ?? [];
      entries.push(handler);
      handlers.set(event, entries);
    }),
    getSize: vi.fn(() => [340, window.height]),
  };
  return window;
}

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("voice indicator", () => {
  it("keeps capture duration inclusive of recording warmup", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const window = createWindow();
    electron.BrowserWindow.mockImplementation(function () {
      return window;
    });
    const indicator = new Indicator();
    await indicator.open(vi.fn(), vi.fn());

    indicator.update("Recording · warming up…");
    vi.setSystemTime(new Date(70_000));
    indicator.update("Listening");
    await Promise.resolve();
    await Promise.resolve();

    expect(window.webContents.executeJavaScript).toHaveBeenLastCalledWith(
      expect.stringContaining("Listening 1:00"),
    );
    indicator.close();
  });

  it("stays nonactivating and visible in macOS Spaces and fullscreen", async () => {
    const window = createWindow();
    electron.BrowserWindow.mockImplementation(function () {
      return window;
    });
    const indicator = new Indicator();
    await indicator.open(vi.fn(), vi.fn());

    expect(electron.BrowserWindow).toHaveBeenCalledWith(
      expect.objectContaining({ focusable: false, fullscreenable: false }),
    );
    expect(window.showInactive).toHaveBeenCalledOnce();
    expect(window.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, {
      visibleOnFullScreen: true,
    });
    if (process.platform === "darwin") {
      expect(window.setAlwaysOnTop).toHaveBeenCalledWith(true, "screen-saver");
    }
    indicator.close();
  });

  it("clears preview text when the capture target is lost", async () => {
    const window = createWindow();
    electron.BrowserWindow.mockImplementation(function () {
      return window;
    });
    const indicator = new Indicator();
    await indicator.open(vi.fn(), vi.fn());

    indicator.text("private preview");
    indicator.text("");
    await Promise.resolve();
    await Promise.resolve();

    expect(window.webContents.executeJavaScript).toHaveBeenLastCalledWith(
      expect.stringContaining('textContent=""'),
    );
    expect(window.height).toBe(62);
    indicator.close();
  });

  it("bounds renderer work to one execution and the latest pending state", async () => {
    let resolve!: () => void;
    const pending = new Promise<void>((done) => {
      resolve = done;
    });
    const window = createWindow();
    window.webContents.executeJavaScript.mockReturnValue(pending);
    electron.BrowserWindow.mockImplementation(function () {
      return window;
    });
    const indicator = new Indicator();
    await indicator.open(vi.fn(), vi.fn());

    indicator.update("Processing…");
    indicator.update("Listening");
    indicator.text("first");
    indicator.text("latest");
    expect(window.webContents.executeJavaScript).toHaveBeenCalledTimes(1);

    resolve();
    await vi.waitFor(() => expect(window.webContents.executeJavaScript).toHaveBeenCalledTimes(2));
    expect(window.webContents.executeJavaScript.mock.calls[1]?.[0]).toContain('"latest"');
    indicator.close();
  });
});
