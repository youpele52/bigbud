import { afterEach, describe, expect, it, vi } from "vitest";

const content = vi.hoisted(() => ({
  bounds: { x: 40, y: 60, width: 1200, height: 800 } as object | undefined,
}));
vi.mock("electron", () => ({
  BrowserWindow: {
    fromWebContents: () => (content.bounds ? { getContentBounds: () => content.bounds } : null),
  },
}));

import { captureFinderDragImage, finderDragImageRect } from "./finderPromiseDragImage";

const contentSize = { width: 1200, height: 800 };
const row = { x: 12, y: 340, width: 248, height: 24 };
const rect = (rowRect: unknown, zoomFactor = 1) =>
  finderDragImageRect({ rowRect, zoomFactor, contentSize });

describe("the rect a Finder drag image is captured from", () => {
  it("takes a row inside the window as it is", () => {
    expect(rect(row)).toEqual(row);
    expect(rect({ x: 0, y: 776, width: 1200, height: 24 })).toEqual({
      x: 0,
      y: 776,
      width: 1200,
      height: 24,
    });
  });

  it("scales CSS pixels by the zoom factor and rounds to whole window points", () => {
    expect(rect({ x: 12.4, y: 340.6, width: 248.2, height: 24 }, 1.25)).toEqual({
      x: 16,
      y: 426,
      width: 310,
      height: 30,
    });
  });

  it.each([
    ["nothing", undefined],
    ["null", null],
    ["a string", "0,0,10,10"],
    ["a missing side", { x: 1, y: 1, width: 10 }],
    ["text for a number", { ...row, x: "12" }],
    ["NaN", { ...row, y: Number.NaN }],
    ["infinity", { ...row, width: Number.POSITIVE_INFINITY }],
    ["a negative origin", { ...row, x: -1 }],
    ["a negative top", { ...row, y: -0.6 }],
    ["no width", { ...row, width: 0 }],
    ["a negative height", { ...row, height: -24 }],
    ["an area under one point", { ...row, width: 0.2 }],
    ["a row past the right edge", { ...row, x: 1000 }],
    ["a row past the bottom edge", { ...row, y: 790 }],
    ["more than a row's height", { ...row, height: 201 }],
    ["the whole window", { x: 0, y: 0, width: 1200, height: 800 }],
  ])("ignores %s", (_what, rowRect) => {
    expect(rect(rowRect)).toBeUndefined();
  });

  it("ignores a row that only fits before zoom, and an unusable zoom or window", () => {
    expect(rect({ ...row, height: 180 }, 1.25)).toBeUndefined();
    expect(rect({ ...row, x: 900 }, 1.25)).toBeUndefined();
    for (const zoom of [0, -1, Number.NaN, Number.POSITIVE_INFINITY])
      expect(rect(row, zoom)).toBeUndefined();
    expect(
      finderDragImageRect({
        rowRect: row,
        zoomFactor: 1,
        contentSize: { width: Number.NaN, height: 800 },
      }),
    ).toBeUndefined();
  });
});

describe("capturing a Finder drag image", () => {
  const png = Buffer.from("png");
  const image = { isEmpty: () => false, toPNG: () => png };
  const sender = (capturePage: (area: object) => Promise<unknown>, zoom = 1) =>
    ({ capturePage: vi.fn(capturePage), getZoomFactor: () => zoom }) as never;
  afterEach(() => {
    vi.useRealTimers();
    content.bounds = { x: 40, y: 60, width: 1200, height: 800 };
  });

  it("captures only the validated row of the sender's own web contents", async () => {
    const from = sender(async () => image, 1.25);
    const capture = captureFinderDragImage(from, { path: "/a", workspaceRoot: "/", rowRect: row });
    const area = { x: 15, y: 425, width: 310, height: 30 };
    expect(await capture).toEqual({ png, ...area });
    expect((from as { capturePage: unknown }).capturePage).toHaveBeenCalledExactlyOnceWith(area);
  });

  it("does not wait, or capture, without a usable row", () => {
    const from = sender(async () => image);
    for (const inApp of [
      undefined,
      null,
      "row",
      { path: "/a", workspaceRoot: "/" },
      { rowRect: { ...row, x: -5 } },
      { rowRect: { x: 0, y: 0, width: 1200, height: 800 } },
    ])
      expect(captureFinderDragImage(from, inApp)).toBeUndefined();
    content.bounds = undefined;
    expect(captureFinderDragImage(from, { rowRect: row })).toBeUndefined();
    expect((from as { capturePage: unknown }).capturePage).not.toHaveBeenCalled();
  });

  it("does not throw when the window cannot be measured", () => {
    const from = {
      capturePage: vi.fn(),
      getZoomFactor: () => {
        throw new Error("Object has been destroyed");
      },
    } as never;
    expect(captureFinderDragImage(from, { rowRect: row })).toBeUndefined();
  });

  it("falls back to no image when the capture fails or is empty", async () => {
    const failing = sender(async () => {
      throw new Error("capture failed");
    });
    expect(await captureFinderDragImage(failing, { rowRect: row })).toBeUndefined();
    const throwing = sender(() => {
      throw new Error("Object has been destroyed");
    });
    expect(captureFinderDragImage(throwing, { rowRect: row })).toBeUndefined();
    const empty = sender(async () => ({ isEmpty: () => true, toPNG: () => png }));
    expect(await captureFinderDragImage(empty, { rowRect: row })).toBeUndefined();
  });

  it("gives up on a slow capture well inside the native mouse-down window", async () => {
    vi.useFakeTimers();
    const capture = captureFinderDragImage(
      sender(() => new Promise(() => undefined)),
      { rowRect: row },
    );
    const settled = vi.fn();
    void capture!.then(settled);
    await vi.advanceTimersByTimeAsync(149);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(vi.getTimerCount()).toBe(0);
  });
});
