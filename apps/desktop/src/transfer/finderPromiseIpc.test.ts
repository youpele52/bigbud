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
}));
vi.mock("electron", () => ({ app: { on: mocks.appOn } }));
vi.mock("../window/ipcAuthorization", () => ({
  authorizedHandle: mocks.handle,
  isIpcSenderAuthorized: () => true,
}));
vi.mock("./macFilePromise", () => ({
  setupMacFilePromiseWindow: () => true,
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
function windowRequest() {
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
    "ssh:fixture",
    "note.txt",
    "file",
  );
  const [, , , write, cancel] = mocks.start.mock.calls[0]!;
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
    expect(await r.finish({ sender: new EventEmitter() }, ready.id, signed)).toBe(false);
    expect(await r.finish({ sender: r.sender }, ready.id, signed)).toBe(true);
    await done;
    expect(await readFile(dest, "utf8")).toBe("fixture bytes");
    expect(await r.finish({ sender: r.sender }, ready.id, signed)).toBe(false);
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
    ).toBe(false);
    await done;
    expect(mocks.publish).not.toHaveBeenCalled();
    expect(await readFile(dest, "utf8")).toBe("original");
  },
);
