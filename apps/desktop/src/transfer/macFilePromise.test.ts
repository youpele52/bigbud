import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ BrowserWindow: { fromWebContents: vi.fn() } }));

const originalPlatform = process.platform;

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, "platform", { configurable: true, value: platform });
}

describe("macOS file-promise addon loading", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    setPlatform(originalPlatform);
    vi.restoreAllMocks();
  });

  // Under Vitest the addon path resolves to src/native/, where no addon is ever built.
  it("warns once with the addon path and reason when the addon cannot be loaded", async () => {
    setPlatform("darwin");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { publishMacPromisedItem } = await import("./macFilePromise");

    expect(publishMacPromisedItem("/stage", "a.txt", "/dest/a.txt")).toBe(false);
    expect(publishMacPromisedItem("/stage", "a.txt", "/dest/a.txt")).toBe(false);

    expect(warn).toHaveBeenCalledOnce();
    const message = String(warn.mock.calls[0]?.[0]);
    expect(message).toMatch(/^\[finder-drag\] /);
    expect(message).toContain("macosFilePromise.node");
    expect(message).toMatch(/Cannot find module/i);
  });

  it("stays quiet where the addon does not apply", async () => {
    setPlatform("linux");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { publishMacPromisedItem } = await import("./macFilePromise");

    expect(publishMacPromisedItem("/stage", "a.txt", "/dest/a.txt")).toBe(false);
    expect(warn).not.toHaveBeenCalled();
  });
});
