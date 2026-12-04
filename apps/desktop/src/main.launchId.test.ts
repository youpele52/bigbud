import { describe, expect, it, vi } from "vitest";

describe("desktop launch id", () => {
  it("is one stable id per app process and changes with a new process", async () => {
    const first = await import("./main.launchId");
    const again = await import("./main.launchId");
    expect(first.DESKTOP_LAUNCH_ID).toMatch(/^[0-9a-f-]{36}$/);
    expect(again.DESKTOP_LAUNCH_ID).toBe(first.DESKTOP_LAUNCH_ID);

    vi.resetModules();
    const restarted = await import("./main.launchId");
    expect(restarted.DESKTOP_LAUNCH_ID).not.toBe(first.DESKTOP_LAUNCH_ID);
  });
});
