import type { FinderDropReceipt } from "@bigbud/contracts/transfer/finderDrop.schema.ts";
import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";
import { isFinderPromiseName } from "@bigbud/shared/finderPromiseName";
import { joinWorkspaceEntryPath } from "../files/filesPanel.dnd";
import { getWsRpcClient } from "../../rpc/wsRpcClient";
import type { WsTransferRpcMethods } from "../../rpc/wsRpcClient.transfers.types";
import { toastManager } from "../ui/toast";

async function waitForPublication(
  api: WsTransferRpcMethods,
  transferId: string,
  destinationPath: string,
) {
  let stop: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      const inspect = (snapshot: TransferSnapshot) => {
        if (snapshot.transferId !== transferId) return;
        if (["done", "doneWithWarnings"].includes(snapshot.state)) {
          if (snapshot.published.some((entry) => entry.destinationPath === destinationPath))
            resolve();
          else reject(new Error("The requested item was not published."));
        } else if (["failed", "cancelled", "expired"].includes(snapshot.state))
          reject(new Error(snapshot.reason || `The download was ${snapshot.state}.`));
      };
      timer = setTimeout(
        () => reject(new Error("The Finder download timed out.")),
        24 * 60 * 60_000,
      );
      stop = api.subscribe(inspect, { onError: reject });
    });
    return await api.getPublishedGrant({ transferId, destinationPath });
  } finally {
    clearTimeout(timer);
    stop?.();
  }
}

/** Native delivery already succeeded; a failed history write must never cancel or retry the copy. */
async function recordFinderDelivery(api: WsTransferRpcMethods, receipt: FinderDropReceipt) {
  try {
    await api.recordFinderDelivery(receipt);
  } catch {
    toastManager.add({
      type: "warning",
      title: "Copied to Finder, but transfer history could not be updated",
      actionProps: { children: "Retry", onClick: () => void recordFinderDelivery(api, receipt) },
    });
  }
}

let finderDropInFlight = false;
let finderDragUnavailable = false;

/**
 * Whether a drag of `name` should become the native Finder drag. The caller decides this inside
 * `dragstart`, before it cancels the HTML drag, because a native drag the desktop app then
 * refused would leave no drag at all. False while a Finder drag from this window is still
 * starting or its drop is still downloading, for a name macOS cannot store, and once the desktop app has said the Finder drag
 * is unavailable; the HTML drag then runs, so the entry can still be dropped inside bigbud.
 */
export function canStartFinderDrag(name: string): boolean {
  return !finderDropInFlight && !finderDragUnavailable && isFinderPromiseName(name);
}

/** Where a dragged row is in the viewport, in CSS pixels, for the desktop app to snapshot. */
export interface FinderDragRowRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Measures the element an HTML drag would show as its drag image: the Files panel row. */
export function finderDragRowRect(row: Element): FinderDragRowRect {
  const { x, y, width, height } = row.getBoundingClientRect();
  return { x, y, width, height };
}

/**
 * Starts the native drag of a remote entry. The one drag serves both drops: Finder downloads the
 * item through a file promise, and bigbud's own drop targets get the Files panel entry. With
 * `rowRect` the drag shows that row, as the HTML drag does, in place of a generic icon.
 */
export async function dragRemoteItemToFinder(
  targetId: string,
  workspaceRoot: string,
  relativePath: string,
  name: string,
  kind: "file" | "directory",
  rowRect?: FinderDragRowRect,
) {
  const bridge = window.desktopBridge;
  if (!bridge?.transferBeginFinderDrop || !bridge.transferFinishFinderDrop) return;
  let promiseId: string | undefined;
  let transferId: string | undefined;
  const api = getWsRpcClient().transfers;
  // Set before the desktop app is asked, so a second drag keeps its HTML drag instead of being
  // refused as busy, and held until this drag ends or its download has been handed to Finder.
  finderDropInFlight = true;
  try {
    const drop = await bridge.transferBeginFinderDrop(targetId, name, kind, {
      path: joinWorkspaceEntryPath(workspaceRoot, relativePath),
      workspaceRoot,
      ...(rowRect ? { rowRect } : {}),
    });
    if (!drop) return;
    promiseId = drop.id;
    transferId = await api.start({
      sources: [{ kind: "workspace", executionTargetId: targetId, workspaceRoot, relativePath }],
      destination: { kind: "local", path: drop.path },
      destinationGrant: drop.grant,
      sourceGrants: [],
      placement: "tree",
    });
    const assertion = await waitForPublication(api, transferId, `${drop.path}/${name}`);
    const receipt = await bridge.transferFinishFinderDrop(drop.id, assertion);
    if (!receipt) throw new Error("Finder could not save the item at the drop location.");
    await recordFinderDelivery(api, receipt);
  } catch (error) {
    if (transferId) {
      const job = (await api.list().catch(() => [])).find((item) => item.transferId === transferId);
      if (job && ["queued", "scanning", "running", "paused"].includes(job.state)) {
        await api.cancel(transferId).catch(() => undefined);
      }
    }
    // Only this wording is lasting. A busy window or a refused item says something else.
    if (error instanceof Error && error.message.startsWith("Finder drag is unavailable"))
      finderDragUnavailable = true;
    if (promiseId) await bridge.transferFinishFinderDrop(promiseId, null).catch(() => undefined);
    toastManager.add({
      type: "error",
      title: "Unable to copy to Finder",
      description:
        error instanceof Error ? error.message : 'Use "Save to" to choose a destination.',
    });
  } finally {
    finderDropInFlight = false;
  }
}
