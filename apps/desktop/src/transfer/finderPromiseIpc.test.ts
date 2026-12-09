import { EventEmitter } from "node:events";
import { createHmac, randomBytes } from "node:crypto";
import { linkSync, unlinkSync } from "node:fs";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import type { DesktopBridge } from "@bigbud/contracts/server/ipc.ts";

const mocks = vi.hoisted(() => ({
  appOn: vi.fn(),
  handle: vi.fn(),
  start: vi.fn(),
  publish: vi.fn(),
  setup: vi.fn(() => true),
}));
vi.mock("electron", () => ({
  app: { on: mocks.appOn },
  BrowserWindow: {
    fromWebContents: () => ({ getContentBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }) }),
  },
}));
vi.mock("../window/ipcAuthorization", () => ({
  authorizedHandle: mocks.handle,
  isIpcSenderAuthorized: () => true,
}));
vi.mock("./macFilePromise", () => ({
  setupMacFilePromiseWindow: mocks.setup,
  closeMacFilePromiseWindow: vi.fn(),
  startMacFilePromise: mocks.start,
  publishMacPromisedItem: mocks.publish,
}));
vi.mock("./transferGrantKey", () => ({ getTransferGrantKeyHex: () => "ab".repeat(32) }));
import { registerFinderPromiseIpc } from "./finderPromiseIpc";
import { transferIpcChannels } from "./transferChannels";

type Ready = NonNullable<
  Awaited<ReturnType<NonNullable<DesktopBridge["transferBeginFinderDrop"]>>>
>;
let root: string;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "bigbud-finder-request-")));
  vi.clearAllMocks();
  mocks.setup.mockReturnValue(true);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});
function assertion(path: string, stage: string) {
  const transferId = "12".repeat(16),
    expiryUnixMs = Date.now() + 25_000,
    nonce128 = randomBytes(16).toString("hex");
  const bytes = [
    "bigbud-transfer-published-v1",
    transferId,
    path,
    stage,
    String(expiryUnixMs),
    nonce128,
  ].map((s) => {
    const b = Buffer.from(s),
      length = Buffer.alloc(4);
    length.writeUInt32BE(b.length);
    return Buffer.concat([length, b]);
  });
  return {
    transferId,
    canonicalLocalPath: path,
    destinationRoot: stage,
    expiryUnixMs,
    nonce128,
    mac: createHmac("sha256", Buffer.from("ab".repeat(32), "hex"))
      .update(Buffer.concat(bytes))
      .digest("hex"),
  };
}
function windowRequest(target = "ssh:fixture", inApp?: unknown) {
  registerFinderPromiseIpc();
  const sender = new EventEmitter();
  const window = Object.assign(new EventEmitter(), { webContents: sender });
  mocks.appOn.mock.calls.find(([event]) => event === "browser-window-created")![1]({}, window);
  sender.emit("did-finish-load");
  const handler = (channel: string) =>
    mocks.handle.mock.calls.find(([name]) => name === channel)![2];
  mocks.start.mockReturnValue(true);
  mocks.publish.mockImplementation((stage: string, name: string, dest: string) => {
    linkSync(join(stage, name), dest);
    unlinkSync(join(stage, name));
    return true;
  });
  const ready: Promise<Ready> = handler(transferIpcChannels.beginFinderDrop)(
    { sender },
    target,
    "note.txt",
    "file",
    inApp,
  );
  ready.catch(() => undefined);
  const [, , , write, cancel] = mocks.start.mock.calls[0] ?? [];
  return {
    sender,
    ready,
    write: write as (dest: string) => Promise<void>,
    cancel,
    finish: handler(transferIpcChannels.finishFinderDrop),
  };
}
it.skipIf(process.platform !== "darwin")(
  "writes only to the native destination after signed publication, not on drag start",
  async () => {
    const r = windowRequest();
    const dest = join(root, "Finder selected name.txt");
    expect(mocks.publish).not.toHaveBeenCalled();
    const done = r.write(dest);
    const ready = await r.ready;
    expect(ready.grant).toMatchObject({
      operation: "download",
      targetId: "ssh:fixture",
      canonicalLocalPath: ready.path,
    });
    const src = join(ready.path, "note.txt");
    await writeFile(src, "fixture bytes");
    const signed = assertion(src, ready.path);
    expect(await r.finish({ sender: new EventEmitter() }, ready.id, signed)).toBeNull();
    const receipt = await r.finish({ sender: r.sender }, ready.id, signed);
    expect(receipt).toMatchObject({
      transferId: signed.transferId,
      publishedPath: src,
      stageRoot: ready.path,
      destinationPath: dest,
      grantNonce128: signed.nonce128,
    });
    await done;
    expect(await readFile(dest, "utf8")).toBe("fixture bytes");
    expect(await r.finish({ sender: r.sender }, ready.id, signed)).toBeNull();
  },
);
it.skipIf(process.platform !== "darwin")(
  "does not grant a directory or start a download for a cancelled drag",
  async () => {
    const r = windowRequest();
    r.cancel(null);
    expect(await r.ready).toBeNull();
    expect(mocks.publish).not.toHaveBeenCalled();
  },
);
it.skipIf(process.platform !== "darwin")(
  "refuses an unsigned output and preserves an existing destination",
  async () => {
    const r = windowRequest();
    const dest = join(root, "existing.txt");
    await writeFile(dest, "original");
    const done = expect(r.write(dest)).rejects.toThrow("verified");
    const ready = await r.ready;
    const src = join(ready.path, "note.txt");
    await writeFile(src, "new");
    expect(
      await r.finish({ sender: r.sender }, ready.id, {
        ...assertion(src, ready.path),
        mac: "00".repeat(32),
      }),
    ).toBeNull();
    await done;
    expect(mocks.publish).not.toHaveBeenCalled();
    expect(await readFile(dest, "utf8")).toBe("original");
  },
);
it.skipIf(process.platform !== "darwin")("accepts a structured SSH alias target id", async () => {
  const r = windowRequest("ssh:host=dev-1&auth=password&user=deck&port=22");
  void r.write(join(root, "alias.txt")).catch(() => undefined);
  expect((await r.ready).grant).toMatchObject({
    targetId: "ssh:host=dev-1&auth=password&user=deck&port=22",
  });
  r.cancel(null);
});
it.skipIf(process.platform !== "darwin")(
  "puts the dragged item's Files panel entry on the same drag for a drop inside the app",
  async () => {
    const r = windowRequest("ssh:fixture", { path: "/root/docs/note.txt", workspaceRoot: "/root" });
    const webDragData = mocks.start.mock.calls[0]![5];
    expect(webDragData.mimeType).toBe("application/x-bigbud-files-panel-entry");
    expect(JSON.parse(webDragData.value)).toEqual({
      name: "note.txt",
      path: "/root/docs/note.txt",
      entryKind: "file",
      executionTargetId: "ssh:fixture",
      workspaceRoot: "/root",
    });
    r.cancel(null);
    expect(await r.ready).toBeNull();
  },
);
it.skipIf(process.platform !== "darwin")(
  "starts a Finder-only drag when the renderer sends no in-app entry",
  async () => {
    const r = windowRequest();
    expect(mocks.start.mock.calls[0]![5]).toBeUndefined();
    r.cancel(null);
    expect(await r.ready).toBeNull();
  },
);
it.skipIf(process.platform !== "darwin")(
  "refuses a drag whose in-app entry names a different item, and frees the window",
  async () => {
    const other = windowRequest("ssh:fixture", { path: "/root/other.txt", workspaceRoot: "/root" });
    // Not the "unavailable" wording, which would turn the renderer's Finder drags off for good.
    await expect(other.ready).rejects.toThrow(
      'This item cannot be dragged to Finder. Use "Save to" instead.',
    );
    expect(mocks.start).not.toHaveBeenCalled();
    const begin = mocks.handle.mock.calls.find(
      ([name]) => name === transferIpcChannels.beginFinderDrop,
    )![2];
    const next = begin({ sender: other.sender }, "ssh:fixture", "note.txt", "file", {
      path: "/root/note.txt",
      workspaceRoot: "/root",
    });
    expect(mocks.start).toHaveBeenCalledOnce();
    mocks.start.mock.calls[0]![4](null);
    expect(await next).toBeNull();
  },
);
function rowDrag(capturePage: () => Promise<unknown>, rowRect: unknown = ROW) {
  registerFinderPromiseIpc();
  const sender = Object.assign(new EventEmitter(), {
    getZoomFactor: () => 1,
    capturePage: vi.fn(capturePage),
  });
  const window = Object.assign(new EventEmitter(), { webContents: sender });
  mocks.appOn.mock.calls.find(([event]) => event === "browser-window-created")![1]({}, window);
  sender.emit("did-finish-load");
  mocks.start.mockReturnValue(true);
  const begin = (): Promise<Ready> =>
    mocks.handle.mock.calls.find(([name]) => name === transferIpcChannels.beginFinderDrop)![2](
      { sender },
      "ssh:fixture",
      "note.txt",
      "file",
      { path: "/root/note.txt", workspaceRoot: "/root", rowRect },
    );
  return { sender, window, begin };
}
const ROW = { x: 12, y: 340, width: 248, height: 24 };
const PNG = Buffer.from("png");
it.skipIf(process.platform !== "darwin")(
  "starts the drag with a snapshot of the dragged row, taken by main from the sender",
  async () => {
    let captured: ((image: unknown) => void) | undefined;
    const r = rowDrag(() => new Promise((resolve) => (captured = resolve)));
    const ready = r.begin();
    expect(r.sender.capturePage).toHaveBeenCalledExactlyOnceWith(ROW);
    expect(mocks.start).not.toHaveBeenCalled();
    // The window is busy while its row is captured, so a second drag cannot overlap this one.
    await expect(r.begin()).rejects.toThrow(
      "A Finder download from this window is still starting.",
    );
    captured!({ isEmpty: () => false, toPNG: () => PNG });
    await vi.waitFor(() => expect(mocks.start).toHaveBeenCalledOnce());
    expect(mocks.start.mock.calls[0]![6]).toEqual({ png: PNG, ...ROW });
    expect(JSON.parse(mocks.start.mock.calls[0]![5].value)).not.toHaveProperty("rowRect");
    mocks.start.mock.calls[0]![4](null);
    expect(await ready).toBeNull();
  },
);
it.skipIf(process.platform !== "darwin")(
  "starts the drag with its generic icon when the row cannot be captured",
  async () => {
    const r = rowDrag(async () => {
      throw new Error("capture failed");
    });
    const ready = r.begin();
    await vi.waitFor(() => expect(mocks.start).toHaveBeenCalledOnce());
    expect(mocks.start.mock.calls[0]![6]).toBeUndefined();
    mocks.start.mock.calls[0]![4](null);
    expect(await ready).toBeNull();
  },
);
it.skipIf(process.platform !== "darwin")(
  "starts at once, without capturing, when the renderer's row is not a row in this window",
  async () => {
    const r = rowDrag(async () => undefined, { x: 0, y: 0, width: 1200, height: 800 });
    const ready = r.begin();
    expect(mocks.start).toHaveBeenCalledOnce();
    expect(mocks.start.mock.calls[0]![6]).toBeUndefined();
    expect(r.sender.capturePage).not.toHaveBeenCalled();
    mocks.start.mock.calls[0]![4](null);
    expect(await ready).toBeNull();
  },
);
it.skipIf(process.platform !== "darwin")(
  "does not start a drag for a window that closed while its row was captured",
  async () => {
    let captured: ((image: unknown) => void) | undefined;
    const r = rowDrag(() => new Promise((resolve) => (captured = resolve)));
    const ready = r.begin();
    r.window.emit("closed");
    captured!({ isEmpty: () => false, toPNG: () => PNG });
    await expect(ready).rejects.toThrow('Finder drag is unavailable. Use "Save to" instead.');
    expect(mocks.start).not.toHaveBeenCalled();
  },
);
it.skipIf(process.platform !== "darwin")(
  "does not start a drag for a window that navigated while its row was captured",
  async () => {
    let captured: ((image: unknown) => void) | undefined;
    const r = rowDrag(() => new Promise((resolve) => (captured = resolve)));
    const ready = r.begin();
    r.sender.emit("did-navigate");
    captured!({ isEmpty: () => false, toPNG: () => PNG });
    expect(await ready).toBeNull();
    expect(mocks.start).not.toHaveBeenCalled();
    expect(r.sender.listenerCount("did-navigate")).toBe(0);
  },
);
it.skipIf(process.platform !== "darwin")(
  "ends quietly, and frees the window, when the mouse was released before the drag began",
  async () => {
    const r = rowDrag(async () => ({ isEmpty: () => false, toPNG: () => PNG }));
    // The addon reports a released button as a cancel without a reason, from inside the start.
    mocks.start.mockImplementationOnce((_sender, _name, _kind, _write, cancel) => {
      cancel(null);
      return true;
    });
    expect(await r.begin()).toBeNull();
    expect(r.sender.listenerCount("destroyed")).toBe(0);
    const next = r.begin();
    await vi.waitFor(() => expect(mocks.start).toHaveBeenCalledTimes(2));
    mocks.start.mock.calls[1]![4](null);
    expect(await next).toBeNull();
  },
);
it("refuses a drag when the native Finder helper is missing, as in dev runs", async () => {
  mocks.setup.mockReturnValue(false);
  registerFinderPromiseIpc();
  const sender = new EventEmitter();
  const window = Object.assign(new EventEmitter(), { webContents: sender });
  mocks.appOn.mock.calls.find(([event]) => event === "browser-window-created")?.[1]({}, window);
  sender.emit("did-finish-load");
  const begin = mocks.handle.mock.calls.find(
    ([name]) => name === transferIpcChannels.beginFinderDrop,
  )![2];
  await expect(begin({ sender }, "ssh:fixture", "note.txt", "file")).rejects.toThrow(
    'Finder drag is unavailable. Use "Save to" instead.',
  );
  // On macOS the helper was asked for this window, so its absence is what refused the drag.
  if (process.platform === "darwin") expect(mocks.setup).toHaveBeenCalledWith(sender);
  expect(mocks.start).not.toHaveBeenCalled();
});
