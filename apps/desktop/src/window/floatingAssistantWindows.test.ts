import { beforeEach, describe, expect, it, vi } from "vitest";

import { DesktopWindowRegistry } from "./DesktopWindowRegistry";
import {
  buildMascotContextMenuTemplate,
  FloatingAssistantWindows,
} from "./floatingAssistantWindows";

interface MockWindow {
  minimized: boolean;
  readonly handlers: Map<string, Array<(...args: never[]) => void>>;
  readonly operations: string[];
  readonly options: Record<string, unknown>;
  readonly webContents: {
    id: number;
    on: ReturnType<typeof vi.fn>;
    send: ReturnType<typeof vi.fn>;
  };
  readonly hide: ReturnType<typeof vi.fn>;
  readonly destroy: ReturnType<typeof vi.fn>;
  readonly focus: ReturnType<typeof vi.fn>;
  readonly getBounds: ReturnType<typeof vi.fn>;
  readonly isDestroyed: ReturnType<typeof vi.fn>;
  readonly isMinimized: ReturnType<typeof vi.fn>;
  readonly restore: ReturnType<typeof vi.fn>;
  readonly setAlwaysOnTop: ReturnType<typeof vi.fn>;
  readonly setPosition: ReturnType<typeof vi.fn>;
  readonly setVisibleOnAllWorkspaces: ReturnType<typeof vi.fn>;
  readonly show: ReturnType<typeof vi.fn>;
  readonly showInactive: ReturnType<typeof vi.fn>;
}

const { mockBuildFromTemplate, mockWindowInstances } = vi.hoisted(() => ({
  mockBuildFromTemplate: vi.fn(
    (_template: ReadonlyArray<{ label?: string; click?: () => void }>) => ({
      popup: vi.fn(),
    }),
  ),
  mockWindowInstances: [] as MockWindow[],
}));

vi.mock("electron", () => ({
  BrowserWindow: class MockBrowserWindow {
    private destroyed = false;
    minimized = false;
    readonly handlers = new Map<string, Array<(...args: never[]) => void>>();
    readonly operations: string[] = [];
    readonly webContents = {
      id: mockWindowInstances.length + 1,
      on: vi.fn(),
      send: vi.fn(),
      setWindowOpenHandler: vi.fn(),
    };
    readonly hide = vi.fn();
    readonly show = vi.fn(() => this.operations.push("show"));
    readonly showInactive = vi.fn(() => this.operations.push("showInactive"));
    readonly focus = vi.fn(() => this.operations.push("focus"));
    readonly destroy = vi.fn(() => {
      this.destroyed = true;
      this.emit("closed");
    });
    readonly setAlwaysOnTop = vi.fn(() => this.operations.push("alwaysOnTop"));
    readonly setVisibleOnAllWorkspaces = vi.fn();
    readonly setPosition = vi.fn();
    readonly loadURL = vi.fn();
    readonly getBounds = vi.fn(() => {
      if (this.destroyed) throw new Error("Object has been destroyed");
      return { x: 920, y: 720, width: 64, height: 64 };
    });
    readonly isDestroyed = vi.fn(() => this.destroyed);
    readonly isMinimized = vi.fn(() => this.minimized);
    readonly restore = vi.fn(() => {
      this.minimized = false;
      this.operations.push("restore");
    });

    constructor(readonly options: Record<string, unknown>) {
      mockWindowInstances.push(this);
    }

    on(event: string, handler: (...args: never[]) => void): this {
      this.addHandler(event, handler);
      return this;
    }

    once(event: string, handler: (...args: never[]) => void): this {
      this.addHandler(event, handler);
      return this;
    }

    private addHandler(event: string, handler: (...args: never[]) => void): void {
      const handlers = this.handlers.get(event) ?? [];
      handlers.push(handler);
      this.handlers.set(event, handlers);
    }

    private emit(event: string, ...args: never[]): void {
      for (const handler of this.handlers.get(event) ?? []) handler(...args);
    }
  },
  Menu: { buildFromTemplate: mockBuildFromTemplate },
  screen: {
    getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1000, height: 800 } }),
    getDisplayNearestPoint: ({ x }: { x: number }) =>
      x < 0
        ? { workArea: { x: -1200, y: 0, width: 1200, height: 900 } }
        : { workArea: { x: 0, y: 0, width: 1000, height: 800 } },
    getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1000, height: 800 } }),
  },
  shell: { openExternal: vi.fn() },
}));

function createWindows(mascotBounds: { x: number; y: number } | null = null, quit = vi.fn()) {
  const registry = new DesktopWindowRegistry(quit);
  const updatePreferences = vi.fn();
  const windows = new FloatingAssistantWindows({
    desktopDir: "/desktop",
    desktopScheme: "bigbud",
    getSafeExternalUrl: () => null,
    isDevelopment: false,
    onOpenMain: vi.fn(),
    onQuit: vi.fn(),
    onRestart: vi.fn(),
    preferences: {
      get: () => ({
        version: 1,
        floatingAssistantEnabled: true,
        mascotVisible: true,
        mascotBounds,
      }),
      update: updatePreferences,
    } as never,
    registry,
    resolveIconPath: () => null,
    spellcheckEnabled: true,
  });
  return { registry, updatePreferences, windows };
}

function emitWindow(window: MockWindow, event: string, ...args: never[]): void {
  for (const handler of window.handlers.get(event) ?? []) handler(...args);
}

describe("FloatingAssistantWindows", () => {
  beforeEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    mockWindowInstances.length = 0;
  });

  it("only keeps open floating surfaces alive, not hidden ones or their preferences", async () => {
    const quit = vi.fn();
    const { registry, windows } = createWindows(null, quit);
    const chat = await windows.openCompactChat();
    const mascot = registry.get("mascot") as unknown as MockWindow;
    windows.hideCompactChat();
    await windows.openCompactChat();
    windows.hideMascot();
    await new Promise<void>((done) => setImmediate(done));
    expect(quit).not.toHaveBeenCalled();
    emitWindow(chat as unknown as MockWindow, "close", { preventDefault: vi.fn() } as never);
    await new Promise<void>((done) => setImmediate(done));
    expect(quit).toHaveBeenCalledOnce();
    expect(mascot.destroy).not.toHaveBeenCalled();
  });

  it("hides compact chat on close while keeping the mascot active", async () => {
    const { registry, windows } = createWindows();
    await windows.openCompactChat();
    const mascot = registry.get("mascot") as unknown as MockWindow;
    const compactChat = registry.get("compact-chat") as unknown as MockWindow;
    const preventDefault = vi.fn();

    emitWindow(compactChat, "close", { preventDefault } as never);

    expect(preventDefault).toHaveBeenCalledOnce();
    expect(compactChat.hide).toHaveBeenCalledOnce();
    expect(compactChat.destroy).not.toHaveBeenCalled();
    expect(mascot.hide).not.toHaveBeenCalled();
    expect(registry.get("mascot")).toBe(mascot);
  });

  it("moves the mascot from the pointer's original grab position", async () => {
    const { registry, windows } = createWindows();
    await windows.ensureMascot();
    const mascot = registry.get("mascot") as unknown as MockWindow;

    expect(windows.beginMascotDrag({ x: 930, y: 730 })).toBe(true);
    expect(windows.moveMascot({ x: 100, y: 200 })).toBe(true);

    expect(mascot.setPosition).toHaveBeenCalledWith(90, 190);

    expect(windows.moveMascot({ x: -300, y: 240 })).toBe(true);
    expect(mascot.setPosition).toHaveBeenLastCalledWith(-310, 230);
  });

  it("renders the mascot on a fully transparent shadowless window", async () => {
    const { windows } = createWindows();
    await windows.ensureMascot();

    expect(mockWindowInstances[0]?.options).toMatchObject({
      backgroundColor: "#00000000",
      frame: false,
      hasShadow: false,
      roundedCorners: false,
      height: 160,
      width: 160,
    });
  });

  it("restores the mascot on the display where it was last moved", async () => {
    const { windows } = createWindows({ x: -400, y: 220 });
    await windows.ensureMascot();

    expect(mockWindowInstances[0]?.options).toMatchObject({
      x: -400,
      y: 220,
    });
  });

  it("debounces mascot position persistence while the window is moving", async () => {
    vi.useFakeTimers();
    const { registry, updatePreferences, windows } = createWindows();
    await windows.ensureMascot();
    const mascot = registry.get("mascot") as unknown as MockWindow;

    emitWindow(mascot, "moved");
    emitWindow(mascot, "moved");

    expect(updatePreferences).not.toHaveBeenCalled();
    vi.advanceTimersByTime(150);
    expect(updatePreferences).toHaveBeenCalledOnce();
    expect(updatePreferences).toHaveBeenCalledWith({ mascotBounds: { x: 920, y: 720 } });
  });

  it("shows compact chat on all workspaces", async () => {
    const { registry, windows } = createWindows();
    await windows.openCompactChat();
    const compactChat = registry.get("compact-chat") as unknown as MockWindow;

    expect(compactChat.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, {
      visibleOnFullScreen: true,
    });
  });

  it("requests always-on-top for both windows even in a Wayland session", async () => {
    vi.stubEnv("XDG_SESSION_TYPE", "wayland");
    const { windows } = createWindows();

    await windows.openCompactChat();

    expect(mockWindowInstances).toHaveLength(2);
    expect(mockWindowInstances[0]?.options.alwaysOnTop).toBe(true);
    expect(mockWindowInstances[1]?.options.alwaysOnTop).toBe(true);
  });

  it("reasserts topmost state before displaying each newly ready window", async () => {
    const { registry, windows } = createWindows();
    await windows.openCompactChat();
    const mascot = registry.get("mascot") as unknown as MockWindow;
    const compactChat = registry.get("compact-chat") as unknown as MockWindow;
    mascot.operations.length = 0;
    compactChat.operations.length = 0;

    emitWindow(mascot, "ready-to-show");
    emitWindow(compactChat, "ready-to-show");

    expect(mascot.operations).toEqual(["alwaysOnTop", "showInactive"]);
    expect(mascot.show).not.toHaveBeenCalled();
    expect(mascot.focus).not.toHaveBeenCalled();
    expect(compactChat.operations).toEqual(["alwaysOnTop", "show"]);
  });

  it("reasserts topmost state when reopening hidden compact chat", async () => {
    const { registry, windows } = createWindows();
    await windows.openCompactChat();
    const compactChat = registry.get("compact-chat") as unknown as MockWindow;
    windows.hideCompactChat();
    compactChat.operations.length = 0;

    await windows.openCompactChat();

    expect(compactChat.operations).toEqual(["alwaysOnTop", "show", "focus"]);
    expect(compactChat.restore).not.toHaveBeenCalled();
  });

  it("restores minimized compact chat before reasserting, showing, and focusing", async () => {
    const { registry, windows } = createWindows();
    await windows.openCompactChat();
    const compactChat = registry.get("compact-chat") as unknown as MockWindow;
    compactChat.minimized = true;
    compactChat.operations.length = 0;

    await windows.openCompactChat();

    expect(compactChat.operations).toEqual(["restore", "alwaysOnTop", "show", "focus"]);
  });

  it("keeps late-ready floating windows hidden while a screenshot is being captured", async () => {
    const { registry, windows } = createWindows();
    await windows.openCompactChat();
    const compactChat = registry.get("compact-chat") as unknown as MockWindow;
    const mascot = registry.get("mascot") as unknown as MockWindow;
    vi.spyOn(windows.screenshots, "isCapturing", "get").mockReturnValue(true);
    compactChat.operations.length = 0;
    mascot.operations.length = 0;
    emitWindow(compactChat, "ready-to-show");
    emitWindow(mascot, "ready-to-show");
    await windows.openCompactChat();
    expect(compactChat.show).not.toHaveBeenCalled();
    expect(mascot.showInactive).not.toHaveBeenCalled();
  });

  it("does not touch a destroyed mascot when disable races compact chat creation", async () => {
    const { registry, windows } = createWindows();

    const compactChat = windows.openCompactChat();
    windows.disable();

    await expect(compactChat).rejects.toThrow(
      "Cannot open compact chat while the floating assistant is disabled.",
    );
    expect(registry.get("compact-chat")).toBeNull();
  });

  it("places Restart bigbud immediately before Quit bigbud", () => {
    const labels = buildMascotContextMenuTemplate({
      computerUseActive: false,
      onStopComputerUse: vi.fn(),
      onDisable: vi.fn(),
      onHideMascot: vi.fn(),
      onOpenChat: vi.fn(),
      onScreenshot: vi.fn(),
      onOpenMain: vi.fn(),
      onQuit: vi.fn(),
      onRestart: vi.fn(),
    }).map((item) => ("label" in item ? item.label : item.type));

    expect(labels).toEqual([
      "Open chat",
      "Add screenshot to chat",
      "New chat",
      "Open bigbud",
      "separator",
      "Hide mascot",
      "Disable floating assistant",
      "separator",
      "Restart bigbud",
      "Quit bigbud",
    ]);
  });

  it("offers Stop computer use only while the mascot reports activity", async () => {
    const { registry, windows } = createWindows();
    await windows.ensureMascot();
    const mascot = registry.get("mascot") as unknown as MockWindow;
    const webContentsHandler = (event: string) =>
      mascot.webContents.on.mock.calls.find(([name]) => name === event)?.[1] as () => void;
    const openMenu = () => {
      (webContentsHandler("context-menu") as (event: unknown, params: unknown) => void)({}, {});
      return mockBuildFromTemplate.mock.lastCall![0];
    };
    const labels = () => openMenu().map((item) => item.label);

    expect(labels()).not.toContain("Stop computer use");
    expect(windows.computerUse.setActive(mascot.webContents.id, true)).toBe(true);
    expect(labels()[0]).toBe("Stop computer use");
    openMenu()[0]!.click!();
    expect(mascot.webContents.send).toHaveBeenCalledExactlyOnceWith(
      "desktop:stop-computer-use-requested",
    );
    windows.computerUse.setActive(mascot.webContents.id, false);
    expect(labels()).not.toContain("Stop computer use");
    for (const event of ["did-start-loading", "render-process-gone"]) {
      windows.computerUse.setActive(mascot.webContents.id, true);
      expect(labels()[0]).toBe("Stop computer use");
      webContentsHandler(event)();
      expect(labels()).not.toContain("Stop computer use");
    }
  });
});
