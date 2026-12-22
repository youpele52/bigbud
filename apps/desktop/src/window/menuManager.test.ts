import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { describe, expect, it, vi } from "vitest";

const menuHarness = vi.hoisted(() => ({
  buildTemplate: null as readonly MenuTemplateEntry[] | null,
  setApplicationMenu: vi.fn(),
}));

type MenuTemplateEntry = {
  accelerator?: string;
  click?: (...args: unknown[]) => void;
  label?: string;
  role?: string;
  submenu?: readonly MenuTemplateEntry[];
  type?: "separator";
};

const focusedWindow = {
  focus: vi.fn(),
  isDestroyed: vi.fn(() => false),
  isVisible: vi.fn(() => true),
  show: vi.fn(),
  webContents: {
    isLoadingMainFrame: vi.fn(() => false),
    once: vi.fn(),
    send: vi.fn(),
  },
};

vi.mock("electron", () => ({
  app: {
    isPackaged: true,
    name: "bigbud",
  },
  BrowserWindow: {
    getAllWindows: vi.fn(() => [focusedWindow]),
    getFocusedWindow: vi.fn(() => focusedWindow),
  },
  dialog: {
    showMessageBox: vi.fn(),
  },
  Menu: {
    buildFromTemplate: vi.fn((template) => {
      menuHarness.buildTemplate = template as readonly MenuTemplateEntry[];
      return { template };
    }),
    setApplicationMenu: menuHarness.setApplicationMenu,
  },
}));

import { COMPUTER_USE_SAFETY_ROLE } from "./DesktopWindowRegistry";
import { configureApplicationMenu, getSafeExternalUrl, makeResolveIconPath } from "./menuManager";
import { buildEditMenu } from "./menuManager.template";
import { configureRendererWindows } from "./rendererWindows";

function findTopLevelMenu(label: string): MenuTemplateEntry | undefined {
  return menuHarness.buildTemplate?.find((entry) => entry.label === label);
}

function getViewMenuEntries(): readonly MenuTemplateEntry[] {
  const viewMenu = menuHarness.buildTemplate?.find((entry) => entry.label === "View");
  if (!viewMenu || !Array.isArray(viewMenu.submenu)) {
    throw new Error("Expected View menu entries to be configured.");
  }

  return viewMenu.submenu;
}

function collectAccelerators(entries: readonly MenuTemplateEntry[] | undefined): string[] {
  if (!entries) {
    return [];
  }

  return entries.flatMap((entry) => {
    const accelerators = entry.accelerator ? [entry.accelerator] : [];
    return accelerators.concat(collectAccelerators(entry.submenu));
  });
}

function getFileMenuEntries(): readonly MenuTemplateEntry[] {
  const fileMenu = menuHarness.buildTemplate?.find((entry) => entry.label === "File");
  if (!fileMenu || !Array.isArray(fileMenu.submenu)) {
    throw new Error("Expected File menu entries to be configured.");
  }

  return fileMenu.submenu;
}

function getWindowMenuEntries(): readonly MenuTemplateEntry[] {
  const windowMenu = menuHarness.buildTemplate?.find((entry) => entry.label === "Window");
  if (!windowMenu || !Array.isArray(windowMenu.submenu)) {
    throw new Error("Expected Window menu entries to be configured.");
  }

  return windowMenu.submenu;
}

describe("configureApplicationMenu", () => {
  it("does not bind mod+w to close the desktop window", () => {
    menuHarness.buildTemplate = null;

    configureApplicationMenu({
      menuActionChannel: "desktop:menu-action",
      getMainWindow: () => focusedWindow as never,
      setMainWindow: vi.fn(),
      makeWindow: () => focusedWindow as never,
      checkForUpdates: async () => false,
      getUpdateState: () => ({ status: "idle" }) as never,
      isDevelopment: false,
    });

    expect(collectAccelerators(menuHarness.buildTemplate ?? [])).not.toContain("CmdOrCtrl+W");

    if (process.platform === "darwin") {
      expect(getFileMenuEntries()).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ role: "close" })]),
      );
      expect(getWindowMenuEntries()).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ role: "close" })]),
      );
    }
  });

  it("replaces full-app reload roles with browser reload actions", () => {
    menuHarness.buildTemplate = null;

    configureApplicationMenu({
      menuActionChannel: "desktop:menu-action",
      getMainWindow: () => focusedWindow as never,
      setMainWindow: vi.fn(),
      makeWindow: () => focusedWindow as never,
      checkForUpdates: async () => false,
      getUpdateState: () => ({ status: "idle" }) as never,
      isDevelopment: false,
    });

    const viewMenuEntries = getViewMenuEntries();

    expect(viewMenuEntries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          accelerator: "Shift+CmdOrCtrl+C",
          label: "Browser context menu",
        }),
        expect.objectContaining({
          accelerator: "CmdOrCtrl+R",
          label: "Reload browser",
        }),
        expect.objectContaining({
          accelerator: "Shift+CmdOrCtrl+R",
          label: "Reload browser and ignore cache",
        }),
      ]),
    );
    expect(viewMenuEntries).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: "reload" }),
        expect.objectContaining({ role: "forceReload" }),
      ]),
    );
  });

  it("labels Electron role items in sentence case", () => {
    menuHarness.buildTemplate = null;

    configureApplicationMenu({
      menuActionChannel: "desktop:menu-action",
      getMainWindow: () => focusedWindow as never,
      setMainWindow: vi.fn(),
      makeWindow: () => focusedWindow as never,
      checkForUpdates: async () => false,
      getUpdateState: () => ({ status: "idle" }) as never,
      isDevelopment: false,
    });

    expect(getViewMenuEntries()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: "toggleDevTools", label: "Toggle developer tools" }),
        expect.objectContaining({ role: "resetZoom", label: "Actual size" }),
        expect.objectContaining({ role: "zoomIn", label: "Zoom in", accelerator: "CmdOrCtrl+=" }),
        expect.objectContaining({ role: "zoomOut", label: "Zoom out" }),
        expect.objectContaining({ role: "togglefullscreen", label: "Toggle full screen" }),
      ]),
    );
    expect(menuHarness.buildTemplate).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ role: "editMenu" })]),
    );
    expect(findTopLevelMenu("Edit")).toEqual(buildEditMenu(process.platform === "darwin"));

    if (process.platform === "darwin") {
      expect(findTopLevelMenu("bigbud")?.submenu).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ role: "about", label: "About bigbud" }),
          expect.objectContaining({ role: "hide", label: "Hide bigbud" }),
          expect.objectContaining({ role: "hideOthers", label: "Hide others" }),
          expect.objectContaining({ role: "unhide", label: "Show all" }),
          expect.objectContaining({ role: "quit", label: "Quit bigbud" }),
        ]),
      );
      expect(getWindowMenuEntries()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ role: "front", label: "Bring all to front" }),
        ]),
      );
    }
  });

  it("dispatches browser actions through the menu action bridge", () => {
    menuHarness.buildTemplate = null;
    focusedWindow.webContents.send.mockClear();

    configureApplicationMenu({
      menuActionChannel: "desktop:menu-action",
      getMainWindow: () => focusedWindow as never,
      setMainWindow: vi.fn(),
      makeWindow: () => focusedWindow as never,
      checkForUpdates: async () => false,
      getUpdateState: () => ({ status: "idle" }) as never,
      isDevelopment: false,
    });

    const viewMenuEntries = getViewMenuEntries();
    const browserContextMenu = viewMenuEntries.find(
      (entry) => entry.label === "Browser context menu",
    );
    const reloadBrowser = viewMenuEntries.find((entry) => entry.label === "Reload browser");
    const reloadIgnoringCache = viewMenuEntries.find(
      (entry) => entry.label === "Reload browser and ignore cache",
    );

    browserContextMenu?.click?.();
    reloadBrowser?.click?.();
    reloadIgnoringCache?.click?.();

    expect(focusedWindow.webContents.send).toHaveBeenNthCalledWith(
      1,
      "desktop:menu-action",
      "toggle-browser-context-menu",
    );
    expect(focusedWindow.webContents.send).toHaveBeenNthCalledWith(
      2,
      "desktop:menu-action",
      "reload-browser",
    );
    expect(focusedWindow.webContents.send).toHaveBeenNthCalledWith(
      3,
      "desktop:menu-action",
      "reload-browser-ignoring-cache",
    );
  });

  it("never sends menu actions to a focused safety window", () => {
    // Regression (review P3): menu actions went to the focused safety renderer.
    menuHarness.buildTemplate = null;
    focusedWindow.webContents.send.mockClear();
    const mainWindow = {
      ...focusedWindow,
      webContents: { ...focusedWindow.webContents, send: vi.fn() },
    };
    configureRendererWindows({
      getRole: (contents) =>
        contents === (focusedWindow.webContents as never) ? COMPUTER_USE_SAFETY_ROLE : "main",
    });
    try {
      configureApplicationMenu({
        menuActionChannel: "desktop:menu-action",
        getMainWindow: () => mainWindow as never,
        setMainWindow: vi.fn(),
        makeWindow: () => mainWindow as never,
        checkForUpdates: async () => false,
        getUpdateState: () => ({ status: "idle" }) as never,
        isDevelopment: false,
      });
      const reload = getViewMenuEntries().find((entry) => entry.label === "Reload browser");
      reload?.click?.();
      expect(focusedWindow.webContents.send).not.toHaveBeenCalled();
      expect(mainWindow.webContents.send).toHaveBeenCalledWith(
        "desktop:menu-action",
        "reload-browser",
      );
    } finally {
      configureRendererWindows({ getRole: () => "main" });
    }
  });

  it("prefers development desktop icons when running in development", () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bigbud-menu-manager-"));
    const desktopDir = path.join(tempRoot, "apps", "desktop", "dist-electron");
    const developmentIconFileName =
      process.platform === "darwin" ? "blueprint-macos-1024.png" : "blueprint-universal-1024.png";
    const developmentIconPath = path.join(tempRoot, "assets", "dev", developmentIconFileName);

    fs.mkdirSync(path.dirname(developmentIconPath), { recursive: true });
    fs.mkdirSync(desktopDir, { recursive: true });
    fs.writeFileSync(developmentIconPath, "dev");

    try {
      const resolveIconPath = makeResolveIconPath(desktopDir, "", true);
      expect(resolveIconPath("png")).toBe(developmentIconPath);
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it("falls back to bundled resources when development desktop icons are unavailable", () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bigbud-menu-manager-"));
    const desktopDir = path.join(tempRoot, "apps", "desktop", "dist-electron");
    const resourceIconPath = path.join(tempRoot, "apps", "desktop", "resources", "icon.png");

    fs.mkdirSync(path.dirname(resourceIconPath), { recursive: true });
    fs.mkdirSync(desktopDir, { recursive: true });
    fs.writeFileSync(resourceIconPath, "prod");

    try {
      const resolveIconPath = makeResolveIconPath(
        desktopDir,
        path.join(tempRoot, "missing-resources"),
        true,
      );
      expect(resolveIconPath("png")).toBe(resourceIconPath);
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it("prefers packaged resource icons outside app.asar when the app is installed", () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bigbud-menu-manager-"));
    const resourcesPath = path.join(tempRoot, "bigbud.app", "Contents", "Resources");
    const desktopDir = path.join(resourcesPath, "app.asar", "apps", "desktop", "dist-electron");
    const asarIconPath = path.join(
      resourcesPath,
      "app.asar",
      "apps",
      "desktop",
      "resources",
      "icon.icns",
    );
    const packagedIconPath = path.join(resourcesPath, "icon.icns");

    fs.mkdirSync(path.dirname(asarIconPath), { recursive: true });
    fs.mkdirSync(path.dirname(packagedIconPath), { recursive: true });
    fs.mkdirSync(desktopDir, { recursive: true });
    fs.writeFileSync(asarIconPath, "asar");
    fs.writeFileSync(packagedIconPath, "packaged");

    try {
      const resolveIconPath = makeResolveIconPath(desktopDir, resourcesPath, false);
      expect(resolveIconPath("icns")).toBe(packagedIconPath);
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});

describe("getSafeExternalUrl", () => {
  it("allows macOS System Settings deep links", () => {
    expect(
      getSafeExternalUrl(
        "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
      ),
    ).toBe("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility");
  });

  it("rejects unsupported protocols", () => {
    expect(getSafeExternalUrl("file:///etc/passwd")).toBeNull();
  });
});
