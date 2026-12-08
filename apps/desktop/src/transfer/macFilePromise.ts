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
  /** Absent in an addon built before in-app drops; the drag then serves Finder only. */
  setPendingWebDragData?(
    nativeViewHandle: Buffer | Uint8Array,
    mimeType?: string,
    value?: string,
  ): boolean;
  /** Absent in an addon built before row drag images; the drag then shows the generic icon. */
  setPendingDragImage?(
    nativeViewHandle: Buffer | Uint8Array,
    png?: Buffer | Uint8Array,
    x?: number,
    y?: number,
    width?: number,
    height?: number,
  ): boolean;
}

/** A PNG snapshot of the dragged row and where that row is, in points from the content's top left. */
export interface MacFilePromiseDragImage {
  readonly png: Buffer | Uint8Array;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** One `DataTransfer` entry that bigbud's own drop targets read from the native drag. */
export interface MacFilePromiseWebDragData {
  readonly mimeType: string;
  readonly value: string;
}

const require = createRequire(__filename);
const windowHandles = new WeakMap<WebContents, Buffer | Uint8Array>();
let native: MacFilePromiseNative | null | undefined;

function loadNative(): MacFilePromiseNative | null {
  if (native !== undefined) return native;
  if (process.platform !== "darwin") return (native = null);
  const addonPath = join(__dirname, "../native/macosFilePromise.node");
  try {
    native = require(addonPath) as MacFilePromiseNative;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(
      `[finder-drag] Could not load the macOS file-promise addon ${addonPath}: ${message}`,
    );
    native = null;
  }
  if (native && !native.setPendingWebDragData)
    console.warn(
      `[finder-drag] The macOS file-promise addon ${addonPath} was built before in-app drops; rebuild it so a name dragged from the Files panel can be dropped inside bigbud.`,
    );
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

/**
 * Begin a native Finder file promise using the latest mouse-down from this exact window. When
 * the button is no longer held, no drag starts: `onCancel(null)` is called and this returns true.
 * `webDragData` rides on the same drag for a drop inside the app's own web content, and
 * `dragImage` is shown under the pointer in place of the generic file or folder icon.
 */
export function startMacFilePromise(
  webContents: WebContents,
  displayBasename: string,
  kind: "file" | "directory",
  onDestination: (exactAbsoluteFileUrlPath: string) => Promise<void>,
  onCancel: (reason: string | null) => void = () => undefined,
  webDragData?: MacFilePromiseWebDragData,
  dragImage?: MacFilePromiseDragImage,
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
  // Always set or clear, so data from an earlier refused drag can never ride on this one.
  // The result is not checked: the addon drops a value over its 16 KiB cap and the drag then
  // serves Finder only. A Files panel entry is at most 4096 (path) + 4096 (workspace root) +
  // 255 (name) + 512 (host) bytes plus under 100 of JSON, about 9 KiB; JSON escaping can double
  // that, so `finderPromiseInAppDragData` leaves out an entry that would not fit.
  if (webDragData) addon.setPendingWebDragData?.(handle, webDragData.mimeType, webDragData.value);
  else addon.setPendingWebDragData?.(handle);
  // Likewise always set or cleared. The addon keeps the generic icon when it cannot decode the
  // snapshot, or when the mouse did not go down on the row the snapshot shows.
  if (dragImage) {
    const { png, x, y, width, height } = dragImage;
    addon.setPendingDragImage?.(handle, png, x, y, width, height);
  } else addon.setPendingDragImage?.(handle);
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
