import { describe, expect, it, vi } from "vitest";

const menuHarness = vi.hoisted(() => ({
  template: null as readonly MenuTemplateEntry[] | null,
  setApplicationMenu: vi.fn(),
}));

type MenuTemplateEntry = {
  accelerator?: string;
  click?: (...args: unknown[]) => void;
  label?: string;
  submenu?: readonly MenuTemplateEntry[];
};

const mainWindow = {
  close: vi.fn(),
  focus: vi.fn(),
  isDestroyed: vi.fn(() => false),
  isVisible: vi.fn(() => true),
  off: vi.fn(),
  on: vi.fn(),
  once: vi.fn(),
  show: vi.fn(),
  webContents: {
    isDestroyed: vi.fn(() => false),
    isFocused: vi.fn(() => true),
    isLoadingMainFrame: vi.fn(() => false),
    once: vi.fn(),
    send: vi.fn(),
  },
};

vi.mock("electron", () => ({
  app: { isPackaged: true, name: "bigbud" },
  BrowserWindow: {
    getAllWindows: vi.fn(() => [mainWindow]),
    getFocusedWindow: vi.fn(() => mainWindow),
  },
  dialog: { showMessageBox: vi.fn() },
  Menu: {
    buildFromTemplate: vi.fn((template) => {
      menuHarness.template = template as readonly MenuTemplateEntry[];
      return { template };
    }),
    setApplicationMenu: menuHarness.setApplicationMenu,
  },
}));

import { configureApplicationMenu, updateMenuBindings } from "./menuManager";
import { configureRendererWindows } from "./rendererWindows";

function findMenuEntry(
  entries: readonly MenuTemplateEntry[] | undefined,
  label: string,
): MenuTemplateEntry | undefined {
  for (const entry of entries ?? []) {
    if (entry.label === label) return entry;
    const nested = findMenuEntry(entry.submenu, label);
    if (nested) return nested;
  }
  return undefined;
}

function configureMenu(): void {
  configureRendererWindows({ getRole: () => "main" });
  configureApplicationMenu({
    menuActionChannel: "desktop:menu-action",
    getMainWindow: () => mainWindow as never,
    setMainWindow: vi.fn(),
    makeWindow: () => mainWindow as never,
    checkForUpdates: async () => false,
    getUpdateState: () => ({ status: "idle" }) as never,
    isDevelopment: false,
  });
}

const settingsBinding = [
  {
    command: "settings.toggle",
    shortcut: {
      key: ",",
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      modKey: true,
    },
  },
] as never;

describe("menu settings shortcut projection", () => {
  it("projects the trusted settings shortcut, preserves clicks, and clears on blur", () => {
    menuHarness.template = null;
    mainWindow.on.mockClear();
    mainWindow.off.mockClear();
    mainWindow.webContents.send.mockClear();
    configureMenu();

    expect(findMenuEntry(menuHarness.template ?? [], "Settings...")?.accelerator).toBeUndefined();
    updateMenuBindings(mainWindow.webContents as never, settingsBinding);
    const settings = findMenuEntry(menuHarness.template ?? [], "Settings...");
    expect(settings?.accelerator).toBe("CmdOrCtrl+,");
    settings?.click?.();
    expect(mainWindow.webContents.send).toHaveBeenCalledWith(
      "desktop:menu-action",
      "open-settings",
    );

    const onBlur = mainWindow.on.mock.calls.find(([event]) => event === "blur")?.[1] as
      | (() => void)
      | undefined;
    expect(onBlur).toBeDefined();
    onBlur?.();
    expect(findMenuEntry(menuHarness.template ?? [], "Settings...")?.accelerator).toBeUndefined();
    expect(mainWindow.off).toHaveBeenCalledWith("blur", onBlur);
  });

  it("ignores snapshots from another renderer", () => {
    menuHarness.template = null;
    configureMenu();
    updateMenuBindings({ ...mainWindow.webContents } as never, settingsBinding);
    expect(findMenuEntry(menuHarness.template ?? [], "Settings...")?.accelerator).toBeUndefined();
  });
});
