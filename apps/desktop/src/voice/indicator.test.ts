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

import { VOICE_WARMING_LABEL } from "@bigbud/shared/voiceLevel";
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
  it("prepares a hidden window that can be discarded without flashing", async () => {
    const window = createWindow();
    electron.BrowserWindow.mockImplementation(function () {
      return window;
    });
    const indicator = new Indicator();
    await indicator.prepare(vi.fn(), vi.fn());
    expect(electron.BrowserWindow).toHaveBeenCalledWith(expect.objectContaining({ show: false }));
    expect(window.loadURL).toHaveBeenCalledOnce();
    indicator.close();
    expect(window.destroy).toHaveBeenCalledOnce();
    expect(window.showInactive).not.toHaveBeenCalled();
  });

  it.each(["copy", "cancel", "expiry"])(
    "keeps recovery nonmodal and private until %s",
    async (action) => {
      vi.useFakeTimers();
      const window = createWindow();
      electron.BrowserWindow.mockImplementation(function () {
        return window;
      });
      const indicator = new Indicator();
      const stop = vi.fn(),
        cancel = vi.fn();
      await indicator.prepare(stop, cancel);
      indicator.show();
      const navigate = window.webContents.on.mock.calls.find(
        ([key]) => key === "will-navigate",
      )![1];
      const click = (key: string) => navigate({ preventDefault: vi.fn() }, `voice-control:${key}`);
      click("copy");
      indicator.recover("private text", "lost");
      expect(electron.dialog.showMessageBox).not.toHaveBeenCalled();
      expect(electron.clipboard.writeText).not.toHaveBeenCalled();
      const script = window.webContents.executeJavaScript.mock.calls.at(-1)?.[0];
      expect(script).toContain("Original focus lost");
      expect(script).not.toContain("private text");
      if (action === "expiry") await vi.advanceTimersByTimeAsync(60_000);
      else click(action);
      click("copy");
      expect(window.destroy).toHaveBeenCalledOnce();
      expect(electron.clipboard.writeText.mock.calls).toEqual(
        action === "copy" ? [["private text"]] : [],
      );
      expect(stop).not.toHaveBeenCalled();
      expect(cancel).not.toHaveBeenCalled();
    },
  );

  it("keeps capture duration inclusive of recording warmup", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const window = createWindow();
    electron.BrowserWindow.mockImplementation(function () {
      return window;
    });
    const indicator = new Indicator();
    await indicator.prepare(vi.fn(), vi.fn());
    indicator.show();

    indicator.update(VOICE_WARMING_LABEL);
    await Promise.resolve();
    await Promise.resolve();
    expect(window.webContents.executeJavaScript).toHaveBeenLastCalledWith(
      expect.stringContaining(`style.color="oklch(76.9% 0.188 70.08)"`),
    );
    vi.setSystemTime(new Date(70_000));
    indicator.update("Listening");
    await Promise.resolve();
    await Promise.resolve();

    expect(window.webContents.executeJavaScript).toHaveBeenLastCalledWith(
      expect.stringContaining("Listening 1:00"),
    );
    expect(window.webContents.executeJavaScript).toHaveBeenLastCalledWith(
      expect.stringContaining(`style.color=""`),
    );
    indicator.close();
  });

  it("stays nonactivating and visible in macOS Spaces and fullscreen", async () => {
    const window = createWindow();
    electron.BrowserWindow.mockImplementation(function () {
      return window;
    });
    const indicator = new Indicator();
    await indicator.prepare(vi.fn(), vi.fn());
    indicator.show();

    expect(electron.BrowserWindow).toHaveBeenCalledWith(
      expect.objectContaining({
        focusable: false,
        fullscreenable: false,
        transparent: true,
        x: 230,
        y: 16,
        width: 340,
      }),
    );
    expect(window.showInactive).toHaveBeenCalledOnce();
    expect(window.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, {
      visibleOnFullScreen: true,
      ...(process.platform === "darwin" ? { skipTransformProcessType: true } : {}),
    });
    if (process.platform === "darwin") {
      expect(window.setAlwaysOnTop).toHaveBeenCalledWith(true, "screen-saver");
    }
    indicator.close();
  });

  it("centers on a narrow secondary work area and keeps preview inside the pill", async () => {
    electron.screen.getDisplayNearestPoint.mockReturnValueOnce({
      workArea: { x: -300, y: 40, width: 300, height: 500 },
    });
    const window = createWindow();
    electron.BrowserWindow.mockImplementation(function () {
      return window;
    });
    const indicator = new Indicator();
    await indicator.prepare(vi.fn(), vi.fn());
    indicator.show();
    expect(electron.BrowserWindow).toHaveBeenCalledWith(
      expect.objectContaining({ x: -300, y: 56, width: 300 }),
    );
    indicator.text("preview");
    expect(window.setSize).not.toHaveBeenCalled();
    indicator.close();
  });

  it("samples bounded peaks and stops rendering when closed", async () => {
    vi.useFakeTimers();
    const window = createWindow();
    electron.BrowserWindow.mockImplementation(function () {
      return window;
    });
    const indicator = new Indicator();
    await indicator.prepare(vi.fn(), vi.fn());
    indicator.show();
    indicator.meter(1.5);
    indicator.meter(0.5);
    indicator.meter(Number.NaN);
    await vi.advanceTimersByTimeAsync(100);
    expect(window.webContents.executeJavaScript).toHaveBeenLastCalledWith(
      expect.stringContaining(",0,1];"),
    );
    // Quiet speech has a mean-square level near 0.02; it must still move the bars.
    indicator.meter(0.0225);
    await vi.advanceTimersByTimeAsync(100);
    expect(window.webContents.executeJavaScript).toHaveBeenLastCalledWith(
      expect.stringContaining(",1,0.3];"),
    );
    indicator.close();
    await vi.advanceTimersByTimeAsync(500);
    expect(window.webContents.executeJavaScript).toHaveBeenCalledTimes(2);
  });

  it("clears preview text when the capture target is lost", async () => {
    const window = createWindow();
    electron.BrowserWindow.mockImplementation(function () {
      return window;
    });
    const indicator = new Indicator();
    await indicator.prepare(vi.fn(), vi.fn());
    indicator.show();

    indicator.text("private preview");
    indicator.text("");
    await Promise.resolve();
    await Promise.resolve();

    expect(window.webContents.executeJavaScript).toHaveBeenLastCalledWith(
      expect.stringContaining('const text=""'),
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
    await indicator.prepare(vi.fn(), vi.fn());
    indicator.show();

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
