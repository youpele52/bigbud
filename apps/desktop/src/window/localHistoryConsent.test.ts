import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserWindow } from "electron";
import { confirmLocalHistory } from "./localHistoryConsent";

const createWindow = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({
  app: { getAppPath: () => "/trusted/app" },
  BrowserWindow: function (options: unknown) {
    return createWindow(options);
  },
  nativeTheme: { shouldUseDarkColors: false },
  screen: { getDisplayMatching: () => ({ workAreaSize: { width: 1920, height: 1080 } }) },
}));

function fixture() {
  const owner = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    webContents: { getZoomFactor: () => 1.5 },
    getBounds: () => ({}),
  });
  let url = "";
  const contents = Object.assign(new EventEmitter(), {
    setWindowOpenHandler: vi.fn(),
    setZoomFactor: vi.fn(),
    getURL: () => url,
  });
  const modal = Object.assign(new EventEmitter(), {
    webContents: contents,
    destroy: vi.fn(),
    show: vi.fn(),
    isDestroyed: () => false,
    isFocused: (): boolean => true,
    loadURL: async (target: string) => {
      url = target;
    },
  });
  createWindow.mockReturnValue(modal);
  const result = confirmLocalHistory(owner as unknown as BrowserWindow);
  return { owner, modal, contents, result };
}

beforeEach(() => createWindow.mockReset());

describe("trusted local history dialog", () => {
  it("loads a bundled, isolated, zoom-matched shared-component window", async () => {
    const { owner, modal, contents, result } = fixture();
    expect(createWindow).toHaveBeenCalledWith(
      expect.objectContaining({
        parent: owner,
        modal: true,
        transparent: true,
        backgroundColor: "#00000000",
        hasShadow: false,
        width: 624,
        height: 378,
        minWidth: 320,
        minHeight: 220,
        resizable: true,
        webPreferences: expect.objectContaining({
          sandbox: true,
          nodeIntegration: false,
          contextIsolation: true,
          devTools: false,
          partition: "bigbud-local-history-consent",
        }),
      }),
    );
    expect(createWindow.mock.calls[0]?.[0].webPreferences).not.toHaveProperty("preload");
    expect(contents.setWindowOpenHandler).toHaveBeenCalledOnce();
    expect(contents.setZoomFactor).toHaveBeenCalledWith(1.5);
    await vi.waitFor(() => expect(modal.show).toHaveBeenCalledOnce());
    const event = { preventDefault: vi.fn() };
    contents.emit("will-navigate", event, "https://local-history.invalid/allow");
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(await result).toBe(true);
  });

  it("treats Cancel and every non-allow navigation as denial", async () => {
    const { contents, result } = fixture();
    contents.emit(
      "will-navigate",
      { preventDefault: vi.fn() },
      "https://local-history.invalid/cancel",
    );
    expect(await result).toBe(false);
  });

  it.each([
    "unfocused",
    "owner closed",
    "renderer gone",
    "unexpected destination",
    "unexpected document",
  ])("fails closed: %s", async (reason) => {
    const { owner, modal, contents, result } = fixture();
    if (reason === "owner closed") owner.emit("closed");
    else if (reason === "renderer gone") contents.emit("render-process-gone");
    else {
      if (reason === "unfocused") modal.isFocused = () => false;
      if (reason === "unexpected document") contents.getURL = () => "file:///outside.html";
      contents.emit(
        "will-navigate",
        { preventDefault: vi.fn() },
        reason === "unexpected destination"
          ? "https://example.invalid"
          : "https://local-history.invalid/allow",
      );
    }
    expect(await result).toBe(false);
  });
});
