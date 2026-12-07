import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const handle = Buffer.alloc(8, 1);
const addon = vi.hoisted(() => ({
  calls: [] as string[],
  startFilePromise: vi.fn(),
  setPendingWebDragData: vi.fn() as ReturnType<typeof vi.fn> | undefined,
}));
vi.mock("electron", () => ({
  BrowserWindow: { fromWebContents: () => ({ getNativeWindowHandle: () => handle }) },
}));
vi.mock("node:module", () => ({ createRequire: () => () => addon }));

const originalPlatform = process.platform;
const webContents = {} as never;
const entry = { mimeType: "application/x-bigbud-files-panel-entry", value: '{"name":"a"}' };

describe("in-app data on the macOS file-promise drag", () => {
  beforeEach(() => {
    vi.resetModules();
    Object.defineProperty(process, "platform", { configurable: true, value: "darwin" });
    addon.calls = [];
    addon.startFilePromise = vi.fn(() => (addon.calls.push("start"), true));
    addon.setPendingWebDragData = vi.fn(() => (addon.calls.push("set"), true));
  });
  afterEach(() => {
    Object.defineProperty(process, "platform", { configurable: true, value: originalPlatform });
  });

  it("hands the entry to the addon before the drag starts", async () => {
    const { startMacFilePromise } = await import("./macFilePromise");
    expect(startMacFilePromise(webContents, "a", "file", async () => {}, undefined, entry)).toBe(
      true,
    );
    expect(addon.setPendingWebDragData).toHaveBeenCalledExactlyOnceWith(
      handle,
      entry.mimeType,
      entry.value,
    );
    expect(addon.calls).toEqual(["set", "start"]);
  });

  it("clears an earlier drag's entry when this drag carries none", async () => {
    const { startMacFilePromise } = await import("./macFilePromise");
    expect(startMacFilePromise(webContents, "a", "file", async () => {})).toBe(true);
    expect(addon.setPendingWebDragData).toHaveBeenCalledExactlyOnceWith(handle);
    expect(addon.calls).toEqual(["set", "start"]);
  });

  it("still starts a Finder-only drag with an addon built before in-app drops", async () => {
    addon.setPendingWebDragData = undefined;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { startMacFilePromise } = await import("./macFilePromise");
    expect(startMacFilePromise(webContents, "a", "file", async () => {}, undefined, entry)).toBe(
      true,
    );
    expect(startMacFilePromise(webContents, "a", "file", async () => {}, undefined, entry)).toBe(
      true,
    );
    expect(addon.calls).toEqual(["start", "start"]);
    // Said once, when the addon loads, so a stale addon is not a silent loss of in-app drops.
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/^\[finder-drag\] .*rebuild/);
    warn.mockRestore();
  });
});
