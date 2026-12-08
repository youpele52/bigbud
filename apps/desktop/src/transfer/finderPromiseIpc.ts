import { app, type WebContents } from "electron";
import { randomUUID } from "node:crypto";
import { lstat, mkdtemp, realpath, rm, rmdir } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import type { DesktopBridge } from "@bigbud/contracts/server/ipc.ts";
import { isFinderPromiseName } from "@bigbud/shared/finderPromiseName";
import { authorizedHandle, isIpcSenderAuthorized } from "../window/ipcAuthorization";
import { captureFinderDragImage } from "./finderPromiseDragImage";
import { finderPromiseInAppDragData } from "./finderPromiseInAppDrag";
import {
  closeMacFilePromiseWindow,
  publishMacPromisedItem,
  setupMacFilePromiseWindow,
  startMacFilePromise,
} from "./macFilePromise";
import { transferIpcChannels } from "./transferChannels";
import { getTransferGrantKeyHex } from "./transferGrantKey";
import { mintTransferGrant } from "./transferGrants";
import { verifyAndConsumePublishedGrant } from "./transferPublishedAssertion";
import { signFinderDropReceipt } from "./finderDropReceipt";
import type { FinderDropReceipt } from "@bigbud/contracts/transfer/finderDrop.schema.ts";

type Ready = Awaited<ReturnType<NonNullable<DesktopBridge["transferBeginFinderDrop"]>>>;
type Pending = {
  owner: WebContents;
  finish: (assertion: unknown) => Promise<FinderDropReceipt | null>;
};
const MAIN = ["main"] as const;
const pending = new Map<string, Pending>();
const readyWindows = new WeakSet<WebContents>();
const busy = new WeakSet<WebContents>();
const FINDER_DRAG_UNAVAILABLE = 'Finder drag is unavailable. Use "Save to" instead.';
const FINDER_DRAG_BUSY =
  'A Finder download from this window is still starting. Try again in a moment, or use "Save to".';
const FINDER_DRAG_ITEM_REFUSED = 'This item cannot be dragged to Finder. Use "Save to" instead.';

async function begin(
  sender: WebContents,
  target: unknown,
  name: unknown,
  kind: unknown,
  inApp: unknown,
): Promise<Ready> {
  const key = getTransferGrantKeyHex();
  // Only this refusal makes the renderer stop asking: its wording is matched there.
  if (!readyWindows.has(sender) || !key) throw new Error(FINDER_DRAG_UNAVAILABLE);
  if (busy.has(sender)) throw new Error(FINDER_DRAG_BUSY);
  if (
    !isFinderPromiseName(name) ||
    typeof target !== "string" ||
    !target.startsWith("ssh:") ||
    target.length > 512 ||
    (kind !== "file" && kind !== "directory")
  )
    throw new Error(FINDER_DRAG_ITEM_REFUSED);
  const webDragData = finderPromiseInAppDragData({ target, name, kind, inApp });
  if (webDragData === null) throw new Error(FINDER_DRAG_ITEM_REFUSED);
  busy.add(sender);
  // The only wait before the native drag starts, and only when the renderer measured a row. The
  // window stays busy across it, and a window that closed or navigated meanwhile gets no drag.
  let left = false;
  const leave = () => {
    left = true;
  };
  let dragImage: Awaited<ReturnType<typeof captureFinderDragImage>>;
  try {
    sender.once("destroyed", leave);
    sender.once("did-navigate", leave);
    sender.once("render-process-gone", leave);
    const capture = captureFinderDragImage(sender, inApp);
    dragImage = capture && (await capture);
  } catch (error) {
    busy.delete(sender);
    throw error;
  } finally {
    sender.off("destroyed", leave);
    sender.off("did-navigate", leave);
    sender.off("render-process-gone", leave);
  }
  if (!readyWindows.has(sender)) {
    busy.delete(sender);
    throw new Error(FINDER_DRAG_UNAVAILABLE);
  }
  if (left) {
    busy.delete(sender);
    return null;
  }
  return new Promise<Ready>((resolve, reject) => {
    const id = randomUUID();
    let closed = false;
    let requested = false;
    let abortWrite: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout>;
    const stop = () => {
      closed = true;
      clearTimeout(timer);
      pending.delete(id);
      busy.delete(sender);
      sender.off("destroyed", cancel);
      sender.off("did-navigate", cancel);
      sender.off("render-process-gone", cancel);
    };
    const cancel = () => {
      if (closed) return;
      stop();
      resolve(null);
      abortWrite?.();
    };
    timer = setTimeout(cancel, 120_000);
    timer.unref();
    sender.once("destroyed", cancel);
    sender.once("did-navigate", cancel);
    sender.once("render-process-gone", cancel);
    const write = async (destination: string) => {
      if (
        closed ||
        requested ||
        !isAbsolute(destination) ||
        !isFinderPromiseName(basename(destination))
      )
        throw new Error("Invalid Finder destination.");
      requested = true;
      let root: string | undefined;
      let identity: { dev: number; ino: number } | undefined;
      let delivered = false;
      try {
        const parent = await realpath(dirname(destination));
        const exactDestination = join(parent, basename(destination));
        if (exactDestination.length > 4096) throw new Error("Invalid Finder destination.");
        root = await mkdtemp(join(parent, ".bigbud-finder-"));
        const stage = root;
        if (stage.length > 4096 || join(stage, name).length > 4096)
          throw new Error("Invalid Finder destination.");
        identity = await lstat(stage);
        const grant = mintTransferGrant(key, {
          operation: "download",
          direction: "download",
          canonicalLocalPath: stage,
          targetId: target,
        });
        if (!grant || closed) throw new Error("Finder download was cancelled.");
        clearTimeout(timer);
        timer = setTimeout(cancel, 24 * 60 * 60_000);
        timer.unref();
        await new Promise<FinderDropReceipt>((complete, fail) => {
          abortWrite = () => fail(new Error("Finder download was cancelled."));
          pending.set(id, {
            owner: sender,
            finish: async (raw) => {
              pending.delete(id);
              try {
                const assertion = verifyAndConsumePublishedGrant(raw, key, stage);
                const source = join(stage, name);
                if (!assertion || assertion.canonicalLocalPath !== source)
                  throw new Error("The downloaded item could not be verified.");
                const [stat, folder, canonical] = await Promise.all([
                  lstat(source),
                  lstat(stage),
                  realpath(source),
                ]);
                if (
                  closed ||
                  canonical !== source ||
                  folder.dev !== identity?.dev ||
                  folder.ino !== identity.ino ||
                  (kind === "file" ? !stat.isFile() : !stat.isDirectory())
                )
                  throw new Error("The downloaded item changed before delivery.");
                const receipt = signFinderDropReceipt({
                  keyHex: key,
                  transferId: assertion.transferId,
                  publishedPath: source,
                  stageRoot: stage,
                  destinationPath: exactDestination,
                  grantNonce128: assertion.nonce128,
                });
                if (!receipt) throw new Error("The Finder delivery could not be recorded.");
                if (!publishMacPromisedItem(stage, name, exactDestination))
                  throw new Error(
                    "Could not save at Finder’s destination without replacing an item.",
                  );
                delivered = true;
                complete(receipt);
                return receipt;
              } catch (error) {
                fail(error);
                return null;
              }
            },
          });
          resolve({ id, path: stage, grant });
        });
      } catch (error) {
        reject(error);
        throw error;
      } finally {
        if (!closed) stop();
        if (root && identity) {
          const current = await lstat(root).catch(() => undefined);
          if (current?.dev === identity.dev && current.ino === identity.ino) {
            if (delivered) await rm(root, { recursive: true }).catch(() => undefined);
            else await rmdir(root).catch(() => undefined);
          }
        }
      }
    };
    try {
      if (
        !startMacFilePromise(
          sender,
          name,
          kind,
          write,
          (reason) => {
            // No reason: the drag was cancelled or the mouse was released before it began.
            if (reason) reject(new Error("Finder could not accept this drag."));
            cancel();
          },
          webDragData,
          dragImage,
        )
      )
        throw new Error('Could not start the Finder drag. Use "Save to" instead.');
    } catch (error) {
      stop();
      reject(error);
    }
  });
}

export function registerFinderPromiseIpc() {
  if (process.platform === "darwin")
    app.on("browser-window-created", (_event, window) => {
      const sender = window.webContents;
      sender.once("did-finish-load", () => {
        if (
          isIpcSenderAuthorized({ sender, senderFrame: sender.mainFrame }, MAIN) &&
          setupMacFilePromiseWindow(sender)
        ) {
          readyWindows.add(sender);
          window.once("closed", () => {
            readyWindows.delete(sender);
            closeMacFilePromiseWindow(sender);
          });
        }
      });
    });
  authorizedHandle(transferIpcChannels.beginFinderDrop, MAIN, (event, target, name, kind, inApp) =>
    begin(event.sender, target, name, kind, inApp),
  );
  authorizedHandle(transferIpcChannels.finishFinderDrop, MAIN, async (event, id, assertion) => {
    const drop = typeof id === "string" ? pending.get(id) : undefined;
    return drop?.owner === event.sender ? drop.finish(assertion) : null;
  });
}
