import { BrowserWindow, type NativeImage, type WebContents } from "electron";
import type { MacFilePromiseDragImage } from "./macFilePromise";

/** Taller than any Files panel row or header name at the largest zoom; nothing bigger is a row. */
const MAX_ROW_HEIGHT = 200;
/**
 * How long the native drag waits for the snapshot. A capture of one row takes about 5 ms; the
 * addon only honours a mouse-down for 3 s (`kMouseEventLifetimeSeconds`), so a slow capture is
 * given up on and the drag starts with the generic icon instead of starting late.
 */
const CAPTURE_TIMEOUT_MS = 150;

export interface FinderDragImageRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * The part of the window to snapshot for a drag of the row the renderer measured, in the
 * integer window points `capturePage` takes. `rowRect` is in CSS pixels of the viewport, which
 * the zoom factor scales to window points. Returns `undefined`, never throwing, for anything
 * that is not a row-sized rectangle wholly inside the window's own content.
 */
export function finderDragImageRect(input: {
  readonly rowRect: unknown;
  readonly zoomFactor: number;
  readonly contentSize: { readonly width: number; readonly height: number };
}): FinderDragImageRect | undefined {
  if (typeof input.rowRect !== "object" || input.rowRect === null) return undefined;
  const { x, y, width, height } = input.rowRect as Record<string, unknown>;
  const zoom = input.zoomFactor;
  const content = input.contentSize;
  if (
    !isFiniteNumber(x) ||
    !isFiniteNumber(y) ||
    !isFiniteNumber(width) ||
    !isFiniteNumber(height) ||
    !isFiniteNumber(zoom) ||
    !isFiniteNumber(content.width) ||
    !isFiniteNumber(content.height) ||
    x < 0 ||
    y < 0 ||
    width <= 0 ||
    height <= 0 ||
    zoom <= 0
  )
    return undefined;
  const left = Math.round(x * zoom);
  const top = Math.round(y * zoom);
  const right = Math.round((x + width) * zoom);
  const bottom = Math.round((y + height) * zoom);
  if (
    right <= left ||
    bottom <= top ||
    right > content.width ||
    bottom > content.height ||
    bottom - top > MAX_ROW_HEIGHT
  )
    return undefined;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * Snapshots the dragged row out of the sender's own web contents, for the native drag to show
 * in place of a generic icon. Main takes the pixels itself; the renderer only says where the row
 * is. Returns `undefined` at once when the renderer sent no usable row, so that drag starts
 * without waiting; otherwise a promise that never rejects and resolves to `undefined` when the
 * capture fails or is not ready in time.
 */
export function captureFinderDragImage(
  sender: WebContents,
  inApp: unknown,
): Promise<MacFilePromiseDragImage | undefined> | undefined {
  if (typeof inApp !== "object" || inApp === null) return undefined;
  const rowRect = (inApp as { rowRect?: unknown }).rowRect;
  if (rowRect === undefined) return undefined;
  let area: FinderDragImageRect | undefined;
  let captured: Promise<NativeImage>;
  try {
    const content = BrowserWindow.fromWebContents(sender)?.getContentBounds();
    if (!content) return undefined;
    area = finderDragImageRect({
      rowRect,
      zoomFactor: sender.getZoomFactor(),
      contentSize: content,
    });
    if (!area) return undefined;
    // Asked for at once, before anything else can delay it or the row can repaint.
    captured = sender.capturePage(area);
  } catch {
    return undefined;
  }
  const rect = area;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    captured.then((image) => (image.isEmpty() ? undefined : { png: image.toPNG(), ...rect })),
    new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), CAPTURE_TIMEOUT_MS);
    }),
  ])
    .catch(() => undefined)
    .finally(() => clearTimeout(timer));
}
