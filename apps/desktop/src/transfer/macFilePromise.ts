import { createRequire } from "node:module";
import { join } from "node:path";
import { BrowserWindow } from "electron";
import type { WebContents } from "electron";

interface MacFilePromiseNative {
  setupWindow(nativeViewHandle: Buffer | Uint8Array): boolean;
  closeWindow(nativeViewHandle: Buffer | Uint8Array): boolean;
  startFilePromise(
    nativeViewHandle: Buffer | Uint8Array,
    displayName: string,
    kind: "file" | "directory",
    onDestination: (
      absolutePath: string,
      complete: (error?: unknown, requestToken?: object) => void,
      requestToken: object,
    ) => void,
    onCancel: (reason: string | null) => void,
  ): boolean;
  publishMacPromisedItem(stageRoot: string, sourceName: string, exactDestination: string): boolean;
}

const require = createRequire(__filename);
const windowHandles = new WeakMap<WebContents, Buffer | Uint8Array>();
let native: MacFilePromiseNative | null | undefined;

function loadNative(): MacFilePromiseNative | null {
  if (native !== undefined) return native;
  if (process.platform !== "darwin") return (native = null);
  try {
    native = require(join(__dirname, "../native/macosFilePromise.node")) as MacFilePromiseNative;
  } catch {
    native = null;
  }
  return native;
}

function nativeViewHandle(webContents: WebContents): Buffer | Uint8Array | null {
  try {
    return BrowserWindow.fromWebContents(webContents)?.getNativeWindowHandle() ?? null;
  } catch {
    return null;
  }
}

/** Install a window-local, bounded mouse-down capture before renderer dragstart can occur. */
export function setupMacFilePromiseWindow(webContents: WebContents): boolean {
  const addon = loadNative();
  const handle = nativeViewHandle(webContents);
  if (!addon || !handle || !addon.setupWindow(handle)) return false;
  windowHandles.set(webContents, handle);
  return true;
}

export function closeMacFilePromiseWindow(webContents: WebContents): void {
  const addon = loadNative();
  const handle = windowHandles.get(webContents);
  windowHandles.delete(webContents);
  if (addon && handle) addon.closeWindow(handle);
}

/** Begin a native Finder file promise using a recent mouse-down from this exact window. */
export function startMacFilePromise(
  webContents: WebContents,
  displayBasename: string,
  kind: "file" | "directory",
  onDestination: (exactAbsoluteFileUrlPath: string) => Promise<void>,
  onCancel: (reason: string | null) => void = () => undefined,
): boolean {
  const addon = loadNative();
  const handle = nativeViewHandle(webContents);
  if (
    !addon ||
    !handle ||
    !displayBasename ||
    displayBasename.includes("/") ||
    displayBasename.includes("\\")
  )
    return false;
  return addon.startFilePromise(
    handle,
    displayBasename,
    kind,
    (destinationPath, complete, requestToken) => {
      let completed = false;
      const finish = (error?: unknown) => {
        if (completed) return;
        completed = true;
        complete(error, requestToken);
      };
      void Promise.resolve()
        .then(() => onDestination(destinationPath))
        .then(
          () => finish(),
          (error: unknown) => finish(error),
        );
    },
    onCancel,
  );
}

/** Atomically move a staged item to Finder's exact promise destination without overwriting. */
export function publishMacPromisedItem(
  stageRoot: string,
  sourceName: string,
  exactDestination: string,
): boolean {
  const addon = loadNative();
  if (!addon) return false;
  return addon.publishMacPromisedItem(stageRoot, sourceName, exactDestination);
}
