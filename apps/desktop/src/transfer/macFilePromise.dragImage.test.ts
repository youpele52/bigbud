import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const handle = Buffer.alloc(8, 1);
const addon = vi.hoisted(() => ({
  calls: [] as string[],
  startFilePromise: vi.fn(),
  setPendingWebDragData: vi.fn(),
  setPendingDragImage: vi.fn() as ReturnType<typeof vi.fn> | undefined,
}));
vi.mock("electron", () => ({
  BrowserWindow: { fromWebContents: () => ({ getNativeWindowHandle: () => handle }) },
}));
vi.mock("node:module", () => ({ createRequire: () => () => addon }));

const originalPlatform = process.platform;
const webContents = {} as never;
const image = { png: Buffer.from("png"), x: 12, y: 340, width: 248, height: 24 };

describe("the row image on the macOS file-promise drag", () => {
  beforeEach(() => {
    vi.resetModules();
    Object.defineProperty(process, "platform", { configurable: true, value: "darwin" });
    addon.calls = [];
    addon.startFilePromise = vi.fn(() => (addon.calls.push("start"), true));
    addon.setPendingWebDragData = vi.fn(() => (addon.calls.push("data"), true));
    addon.setPendingDragImage = vi.fn(() => (addon.calls.push("image"), true));
  });
  afterEach(() => {
    Object.defineProperty(process, "platform", { configurable: true, value: originalPlatform });
  });

  it("hands the snapshot and its place to the addon before the drag starts", async () => {
    const { startMacFilePromise } = await import("./macFilePromise");
    expect(
      startMacFilePromise(webContents, "a", "file", async () => {}, undefined, undefined, image),
    ).toBe(true);
    expect(addon.setPendingDragImage).toHaveBeenCalledExactlyOnceWith(
      handle,
      image.png,
      12,
      340,
      248,
      24,
    );
    expect(addon.calls).toEqual(["data", "image", "start"]);
  });

  it("clears an earlier drag's snapshot when this drag has none", async () => {
    const { startMacFilePromise } = await import("./macFilePromise");
    expect(startMacFilePromise(webContents, "a", "file", async () => {})).toBe(true);
    expect(addon.setPendingDragImage).toHaveBeenCalledExactlyOnceWith(handle);
    expect(addon.calls).toEqual(["data", "image", "start"]);
  });

  it("still starts the drag when the addon refuses the snapshot", async () => {
    addon.setPendingDragImage = vi.fn(() => (addon.calls.push("image"), false));
    const { startMacFilePromise } = await import("./macFilePromise");
    expect(
      startMacFilePromise(webContents, "a", "file", async () => {}, undefined, undefined, image),
    ).toBe(true);
    expect(addon.calls).toEqual(["data", "image", "start"]);
  });

  it("starts the drag with its generic icon on an addon built before row images", async () => {
    addon.setPendingDragImage = undefined;
    const { startMacFilePromise } = await import("./macFilePromise");
    expect(
      startMacFilePromise(webContents, "a", "file", async () => {}, undefined, undefined, image),
    ).toBe(true);
    expect(addon.calls).toEqual(["data", "start"]);
    expect(addon.startFilePromise.mock.calls[0]).toHaveLength(5);
  });

  it("leaves nothing behind when the drag is refused before the addon is asked", async () => {
    const { startMacFilePromise } = await import("./macFilePromise");
    expect(
      startMacFilePromise(webContents, "a/b", "file", async () => {}, undefined, undefined, image),
    ).toBe(false);
    expect(addon.calls).toEqual([]);
  });
});
