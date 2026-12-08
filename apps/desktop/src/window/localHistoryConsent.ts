import { BrowserWindow, nativeTheme, screen } from "electron";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const allow = "https://local-history.invalid/allow";

function consentDocumentUrl(): string {
  const file = pathToFileURL(
    join(__dirname, "../resources/local-history-consent/local-history-consent.html"),
  );
  file.searchParams.set("theme", nativeTheme.shouldUseDarkColors ? "dark" : "light");
  return file.href;
}

export function confirmLocalHistory(owner: BrowserWindow | null): Promise<boolean> {
  if (!owner || owner.isDestroyed()) return Promise.resolve(false);

  const trustedOwner = owner;
  const zoomFactor = owner.webContents.getZoomFactor();
  const workArea = screen.getDisplayMatching(owner.getBounds()).workAreaSize;
  const windowWidth = Math.min(Math.round(416 * zoomFactor), Math.floor(workArea.width * 0.9));
  const windowHeight = Math.min(Math.round(252 * zoomFactor), Math.floor(workArea.height * 0.9));
  const documentUrl = consentDocumentUrl();
  return new Promise((resolve) => {
    const modal = new BrowserWindow({
      parent: owner,
      modal: true,
      show: false,
      width: windowWidth,
      height: windowHeight,
      minWidth: Math.min(320, windowWidth),
      minHeight: Math.min(220, windowHeight),
      useContentSize: true,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      hasShadow: false,
      resizable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      autoHideMenuBar: true,
      title: "Local history",
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        devTools: false,
        partition: "bigbud-local-history-consent",
      },
    });
    const contents = modal.webContents;
    let settled = false;

    function finish(accepted: boolean) {
      if (settled) return;
      settled = true;
      trustedOwner.removeListener("closed", deny);
      if (!modal.isDestroyed()) modal.destroy();
      resolve(accepted);
    }
    function deny() {
      finish(false);
    }

    owner.once("closed", deny);
    modal.once("closed", deny);
    contents.once("render-process-gone", deny);
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-navigate", (event, url) => {
      event.preventDefault();
      const trustedDecision =
        url === allow &&
        contents.getURL() === documentUrl &&
        modal.isFocused() &&
        !owner.isDestroyed();
      finish(trustedDecision);
    });
    contents.on("before-input-event", (event, input) => {
      if (input.key === "Escape") {
        event.preventDefault();
        deny();
      }
    });

    try {
      contents.setZoomFactor(zoomFactor);
      void modal.loadURL(documentUrl).then(() => {
        if (!settled) modal.show();
      }, deny);
    } catch {
      deny();
    }
  });
}
