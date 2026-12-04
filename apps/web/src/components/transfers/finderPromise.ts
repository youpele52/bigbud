import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";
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

export async function dragRemoteItemToFinder(
  targetId: string,
  workspaceRoot: string,
  relativePath: string,
  name: string,
  kind: "file" | "directory",
) {
  const bridge = window.desktopBridge;
  if (!bridge?.transferBeginFinderDrop || !bridge.transferFinishFinderDrop) return;
  let promiseId: string | undefined;
  let transferId: string | undefined;
  const api = getWsRpcClient().transfers;
  try {
    const drop = await bridge.transferBeginFinderDrop(targetId, name, kind);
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
    if (!(await bridge.transferFinishFinderDrop(drop.id, assertion)))
      throw new Error("Finder could not save the item at the drop location.");
  } catch (error) {
    if (transferId) {
      const job = (await api.list().catch(() => [])).find((item) => item.transferId === transferId);
      if (job && ["queued", "scanning", "running", "paused"].includes(job.state)) {
        await api.cancel(transferId).catch(() => undefined);
      }
    }
    if (promiseId) await bridge.transferFinishFinderDrop(promiseId, null).catch(() => undefined);
    toastManager.add({
      type: "error",
      title: "Unable to copy to Finder",
      description: error instanceof Error ? error.message : "Use Save to to choose a destination.",
    });
  }
}
