import { authorizedHandle, authorizedOn, BROAD_RENDERER_ROLES } from "./window/ipcAuthorization";
import { broadRendererWindows } from "./window/rendererWindows";
import { resolveResourcePath } from "./window/menuManager";
import { join } from "node:path";
import { app, BrowserWindow, powerMonitor } from "electron";
import { appIconAsset, activeIcon, iconPreference, type AppIcon } from "@bigbud/shared/appIcon";
import type { DesktopPreferencesStore } from "./window/desktopPreferences";

export function installAppIcon(development: boolean, store: DesktopPreferencesStore) {
  let preference = iconPreference(store.get().appIcon, development);
  let applied: AppIcon | undefined;
  function pathFor(icon: AppIcon) {
    if (!app.isPackaged) return join(__dirname, "../../../assets", appIconAsset(icon));
    const path = resolveResourcePath(
      join("app-icons", `${icon}.png`),
      __dirname,
      process.resourcesPath ?? __dirname,
    );
    if (!path) throw new Error(`Missing app icon: ${icon}`);
    return path;
  }
  function setWindowIcon(win: BrowserWindow, icon: AppIcon) {
    if (process.platform === "darwin" || win.isDestroyed()) return true;
    try {
      win.setIcon(pathFor(icon));
      return true;
    } catch (error) {
      console.warn("Window icon unavailable", error);
      return false;
    }
  }
  function refresh() {
    const icon = activeIcon(preference);
    if (icon === applied) return;
    if (process.platform === "darwin") {
      if (!(app.isPackaged && !applied && icon === "classic")) {
        try {
          app.dock?.setIcon(pathFor(icon));
        } catch (error) {
          console.warn("Dock icon unavailable", error);
          return;
        }
      }
    } else {
      let success = true;
      for (const win of BrowserWindow.getAllWindows()) {
        if (!setWindowIcon(win, icon)) success = false;
      }
      if (!success) {
        applied = undefined;
        return;
      }
    }
    applied = icon;
  }
  authorizedOn("desktop:get-app-icon", BROAD_RENDERER_ROLES, (event) => {
    event.returnValue = preference;
  });
  authorizedHandle("desktop:set-app-icon", BROAD_RENDERER_ROLES, (_event, value: unknown) => {
    const next = iconPreference(value, development);
    store.update({ appIcon: next }, { requirePersistence: true });
    preference = next;
    refresh();
    for (const win of broadRendererWindows()) {
      try {
        win.webContents.send("desktop:app-icon", preference);
      } catch (error) {
        // A closing renderer must not invalidate a persisted choice or skip other windows.
        console.warn("Could not notify window of app icon change", error);
      }
    }
    return true;
  });
  app.on("browser-window-created", (_event, win) => {
    if (!setWindowIcon(win, activeIcon(preference))) applied = undefined;
  });
  powerMonitor.on("resume", refresh);
  setInterval(refresh, 60000).unref();
  refresh();
}
