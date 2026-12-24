import { describe, expect, it, vi } from "vitest";

import { COMPUTER_USE_SAFETY_ROLE, DesktopWindowRegistry } from "./DesktopWindowRegistry";

function createWindow(id: number) {
  const handlers = new Map<string, () => void>();
  const webContents = { id };
  let destroyed = false;
  return {
    get webContents() {
      if (destroyed) throw new Error("Object has been destroyed");
      return webContents;
    },
    isDestroyed: () => destroyed,
    once: vi.fn((event: string, handler: () => void) => handlers.set(event, handler)),
    close: () => {
      destroyed = true;
      handlers.get("closed")?.();
    },
  };
}

describe("DesktopWindowRegistry", () => {
  it("quits when the last workspace closes, regardless of auxiliary windows", async () => {
    const quit = vi.fn();
    const registry = new DesktopWindowRegistry(quit);
    const main = createWindow(1);
    const remote = createWindow(2);
    const another = createWindow(3);
    registry.register("main", main as never);
    registry.register("remote-backend", remote as never);
    registry.register("remote-backend", another as never);
    registry.register(COMPUTER_USE_SAFETY_ROLE, createWindow(4) as never);
    main.close();
    remote.close();
    await new Promise<void>((done) => setImmediate(done));
    expect(quit).not.toHaveBeenCalled();
    another.close();
    await new Promise<void>((done) => setImmediate(done));
    expect(quit).toHaveBeenCalledOnce();
  });

  it("does not quit if a replacement workspace opens during the same close event", async () => {
    const quit = vi.fn();
    const registry = new DesktopWindowRegistry(quit);
    const main = createWindow(1);
    registry.register("main", main as never);
    main.close();
    registry.register("main", createWindow(2) as never);
    await new Promise<void>((done) => setImmediate(done));
    expect(quit).not.toHaveBeenCalled();
  });

  it("uses registered web contents identity and clears destroyed roles", () => {
    const registry = new DesktopWindowRegistry();
    const mascot = createWindow(42);
    const mascotWebContents = mascot.webContents;
    registry.register("mascot", mascot as never);

    expect(registry.getRole(mascotWebContents as never)).toBe("mascot");
    expect(registry.get("mascot")).toBe(mascot);

    expect(() => mascot.close()).not.toThrow();

    expect(registry.getRole(mascotWebContents as never)).toBeNull();
    expect(registry.get("mascot")).toBeNull();
  });

  it("never treats the restricted safety role as a trusted broad renderer", () => {
    const registry = new DesktopWindowRegistry();
    const safety = createWindow(7);
    const main = createWindow(8);
    registry.register(COMPUTER_USE_SAFETY_ROLE, safety as never);
    registry.register("main", main as never);

    expect(registry.getRole(safety.webContents as never)).toBe(COMPUTER_USE_SAFETY_ROLE);
    expect(registry.isTrusted(safety.webContents as never)).toBe(false);
    expect(registry.isTrusted(main.webContents as never)).toBe(true);
    // Broadcast targets are broad renderers only.
    expect(registry.all()).toEqual([main]);
  });
});
