import * as FS from "node:fs";
import * as Path from "node:path";

import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  type MenuItemConstructorOptions,
  type WebContents,
} from "electron";
import type { DesktopUpdateState } from "@bigbud/contracts";
import type { ResolvedKeybindingsConfig } from "@bigbud/contracts/server/keybindings.ts";

import { getAutoUpdateDisabledReason } from "../updater/updateState";
import { projectSettingsAccelerator } from "./menuManager.shortcuts";
import { buildEditMenu } from "./menuManager.template";
import { broadRendererWindows } from "./rendererWindows";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface MenuManagerDeps {
  readonly menuActionChannel: string;
  readonly getMainWindow: () => BrowserWindow | null;
  readonly setMainWindow: (w: BrowserWindow) => void;
  readonly makeWindow: () => BrowserWindow;
  readonly checkForUpdates: (reason: string) => Promise<boolean>;
  readonly getUpdateState: () => DesktopUpdateState;
  readonly isDevelopment: boolean;
}

// ---------------------------------------------------------------------------
// Safe external URL validation
// ---------------------------------------------------------------------------

export function getSafeExternalUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== "string" || rawUrl.length === 0) {
    return null;
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    return null;
  }

  if (
    parsedUrl.protocol !== "https:" &&
    parsedUrl.protocol !== "http:" &&
    parsedUrl.protocol !== "x-apple.systempreferences:"
  ) {
    return null;
  }

  return parsedUrl.toString();
}

// ---------------------------------------------------------------------------
// Icon / resource resolution
// ---------------------------------------------------------------------------

export function resolveResourcePath(
  fileName: string,
  desktopDir: string,
  resourcesPath: string,
): string | null {
  const bundledCandidates = [
    Path.join(desktopDir, "../resources", fileName),
    Path.join(desktopDir, "../prod-resources", fileName),
  ];
  const packagedCandidates = [
    Path.join(resourcesPath, fileName),
    Path.join(resourcesPath, "resources", fileName),
  ];
  const candidates = app.isPackaged
    ? [...packagedCandidates, ...bundledCandidates]
    : [...bundledCandidates, ...packagedCandidates];

  for (const candidate of candidates) {
    if (FS.existsSync(candidate)) {
      return candidate;
    }
  }

  return null;
}

export function makeResolveIconPath(
  desktopDir: string,
  resourcesPath: string,
  isDevelopment = false,
): (ext: "ico" | "icns" | "png") => string | null {
  return (ext) => {
    if (isDevelopment) {
      const repoRoot = Path.resolve(desktopDir, "../../..");
      const developmentFileName =
        ext === "ico"
          ? "blueprint-windows.ico"
          : process.platform === "darwin"
            ? "blueprint-macos-1024.png"
            : "blueprint-universal-1024.png";
      const developmentIconPath = Path.join(repoRoot, "assets", "dev", developmentFileName);
      if (FS.existsSync(developmentIconPath)) {
        return developmentIconPath;
      }
    }

    return resolveResourcePath(`icon.${ext}`, desktopDir, resourcesPath);
  };
}

// ---------------------------------------------------------------------------
// Application menu
// ---------------------------------------------------------------------------

/** Menu actions never target the restricted safety renderer. */
function focusedBroadWindow(): BrowserWindow | null {
  const focused = BrowserWindow.getFocusedWindow();
  return focused && broadRendererWindows().includes(focused) ? focused : null;
}

function dispatchMenuAction(deps: MenuManagerDeps, action: string): void {
  const existingWindow = focusedBroadWindow() ?? deps.getMainWindow() ?? broadRendererWindows()[0];
  const targetWindow = existingWindow ?? deps.makeWindow();
  if (!existingWindow) {
    deps.setMainWindow(targetWindow);
  }

  const send = () => {
    if (targetWindow.isDestroyed()) return;
    targetWindow.webContents.send(deps.menuActionChannel, action);
    if (!targetWindow.isVisible()) {
      targetWindow.show();
    }
    targetWindow.focus();
  };

  if (targetWindow.webContents.isLoadingMainFrame()) {
    targetWindow.webContents.once("did-finish-load", send);
    return;
  }

  send();
}

async function checkForUpdatesFromMenu(deps: MenuManagerDeps): Promise<void> {
  await deps.checkForUpdates("menu");

  const state = deps.getUpdateState();
  if (state.status === "up-to-date") {
    void dialog.showMessageBox({
      type: "info",
      title: "You're up to date!",
      message: `bigbud ${state.currentVersion} is currently the newest version available.`,
      buttons: ["OK"],
    });
  } else if (state.status === "error") {
    void dialog.showMessageBox({
      type: "warning",
      title: "Update check failed",
      message: "Could not check for updates.",
      detail: state.message ?? "An unknown error occurred. Please try again later.",
      buttons: ["OK"],
    });
  }
}

interface ActiveMenuProjection {
  readonly sender: WebContents;
  readonly window: BrowserWindow;
  readonly onBlur: () => void;
  readonly onClosed: () => void;
}

let configuredMenu: (() => void) | null = null;
let configuredMenuDeps: MenuManagerDeps | null = null;
let settingsMenuItems: MenuItemConstructorOptions[] = [];
let activeMenuProjection: ActiveMenuProjection | null = null;

function clearMenuProjection(): void {
  if (activeMenuProjection) {
    activeMenuProjection.window.off("blur", activeMenuProjection.onBlur);
    activeMenuProjection.window.off("closed", activeMenuProjection.onClosed);
    activeMenuProjection = null;
  }
  for (const item of settingsMenuItems) delete item.accelerator;
  configuredMenu?.();
}

/** Apply only the current trusted main window's already-resolved settings shortcut. */
export function updateMenuBindings(sender: WebContents, bindings: ResolvedKeybindingsConfig): void {
  const deps = configuredMenuDeps;
  const mainWindow = deps?.getMainWindow();
  if (
    !deps ||
    !mainWindow ||
    mainWindow.isDestroyed() ||
    mainWindow.webContents !== sender ||
    BrowserWindow.getFocusedWindow() !== mainWindow ||
    !broadRendererWindows().includes(mainWindow) ||
    sender.isDestroyed() ||
    !sender.isFocused()
  ) {
    return;
  }

  if (!Array.isArray(bindings) || bindings.length > 256) {
    clearMenuProjection();
    return;
  }

  let accelerator: string | null = null;
  try {
    accelerator = projectSettingsAccelerator(bindings);
  } catch {
    // Invalid snapshots fail closed; explicit menu clicks remain available.
  }

  if (activeMenuProjection?.sender !== sender) {
    clearMenuProjection();
    const onBlur = () => {
      if (activeMenuProjection?.sender === sender) clearMenuProjection();
    };
    const onClosed = () => {
      if (activeMenuProjection?.sender === sender) clearMenuProjection();
    };
    mainWindow.on("blur", onBlur);
    mainWindow.once("closed", onClosed);
    activeMenuProjection = { sender, window: mainWindow, onBlur, onClosed };
  }

  for (const item of settingsMenuItems) {
    if (accelerator) item.accelerator = accelerator;
    else delete item.accelerator;
  }
  configuredMenu?.();
}

function handleCheckForUpdatesMenuClick(deps: MenuManagerDeps): void {
  const disabledReason = getAutoUpdateDisabledReason({
    isDevelopment: deps.isDevelopment,
    isPackaged: app.isPackaged,
    platform: process.platform,
    appImage: process.env.APPIMAGE,
    disabledByEnv: process.env.BIGBUD_DISABLE_AUTO_UPDATE === "1",
  });
  if (disabledReason) {
    console.info("[desktop-updater] Manual update check requested, but updates are disabled.");
    void dialog.showMessageBox({
      type: "info",
      title: "Updates unavailable",
      message: "Automatic updates are not available right now.",
      detail: disabledReason,
      buttons: ["OK"],
    });
    return;
  }

  if (!broadRendererWindows().length) {
    deps.setMainWindow(deps.makeWindow());
  }
  void checkForUpdatesFromMenu(deps);
}

export function configureApplicationMenu(deps: MenuManagerDeps): void {
  clearMenuProjection();
  configuredMenu = null;
  configuredMenuDeps = deps;
  settingsMenuItems = [];
  const template: MenuItemConstructorOptions[] = [];

  const makeSettingsMenuItem = (): MenuItemConstructorOptions => {
    const item: MenuItemConstructorOptions = {
      label: "Settings...",
      click: () => dispatchMenuAction(deps, "open-settings"),
    };
    settingsMenuItems.push(item);
    return item;
  };

  if (process.platform === "darwin") {
    template.push({
      label: app.name,
      submenu: [
        { role: "about", label: `About ${app.name}` },
        {
          label: "Check for updates...",
          click: () => handleCheckForUpdatesMenuClick(deps),
        },
        { type: "separator" },
        makeSettingsMenuItem(),
        { type: "separator" },
        { role: "services" },
        { type: "separator" },
        { role: "hide", label: `Hide ${app.name}` },
        { role: "hideOthers", label: "Hide others" },
        { role: "unhide", label: "Show all" },
        { type: "separator" },
        { role: "quit", label: `Quit ${app.name}` },
      ],
    });
  }

  template.push(
    {
      label: "File",
      submenu: [
        ...(process.platform === "darwin"
          ? []
          : [makeSettingsMenuItem(), { type: "separator" as const }]),
        ...(process.platform === "darwin"
          ? [
              {
                label: "Close window",
                click: () => deps.getMainWindow()?.close(),
              },
            ]
          : [{ role: "quit" as const }]),
      ],
    },
    buildEditMenu(process.platform === "darwin"),
    {
      label: "View",
      submenu: [
        {
          label: "Browser context menu",
          accelerator: "Shift+CmdOrCtrl+C",
          click: () => dispatchMenuAction(deps, "toggle-browser-context-menu"),
        },
        { type: "separator" },
        {
          label: "Reload browser",
          accelerator: "CmdOrCtrl+R",
          click: () => dispatchMenuAction(deps, "reload-browser"),
        },
        {
          label: "Reload browser and ignore cache",
          accelerator: "Shift+CmdOrCtrl+R",
          click: () => dispatchMenuAction(deps, "reload-browser-ignoring-cache"),
        },
        { role: "toggleDevTools", label: "Toggle developer tools" },
        { type: "separator" },
        { role: "resetZoom", label: "Actual size" },
        { role: "zoomIn", label: "Zoom in", accelerator: "CmdOrCtrl+=" },
        { role: "zoomIn", label: "Zoom in", accelerator: "CmdOrCtrl+Plus", visible: false },
        { role: "zoomOut", label: "Zoom out" },
        { type: "separator" },
        { role: "togglefullscreen", label: "Toggle full screen" },
      ],
    },
    ...(process.platform === "darwin"
      ? [
          {
            label: "Window",
            submenu: [
              { role: "minimize" as const },
              { role: "zoom" as const },
              { type: "separator" as const },
              { role: "front" as const, label: "Bring all to front" },
            ],
          },
        ]
      : [{ role: "windowMenu" as const }]),
    {
      role: "help",
      submenu: [
        {
          label: "Check for updates...",
          click: () => handleCheckForUpdatesMenuClick(deps),
        },
      ],
    },
  );

  configuredMenu = () => Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  configuredMenu();
}
