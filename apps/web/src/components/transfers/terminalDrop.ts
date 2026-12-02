import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";

import { getWsRpcClient } from "../../rpc/wsRpcClient";
import { toastManager } from "../ui/toast";

const completed = (state: TransferSnapshot["state"]) =>
  state === "done" || state === "doneWithWarnings";

export async function transferTerminalDrop(input: {
  readonly executionTargetId: string;
  readonly workspaceRoot: string;
}): Promise<ReadonlyArray<string>> {
  const grants = await window.desktopBridge?.transferGrantDroppedSources(input.executionTargetId);
  if (!grants?.length) return [];
  const client = getWsRpcClient().transfers;
  const transferId = await client.start({
    sources: grants.map((grant) => ({ kind: "local" as const, path: grant.canonicalLocalPath })),
    destination: {
      kind: "workspace",
      executionTargetId: input.executionTargetId,
      workspaceRoot: input.workspaceRoot,
      relativePath: ".",
    },
    placement: "terminalStaging",
    sourceGrants: grants,
  });
  return new Promise((resolve) => {
    let settled = false;
    const finish = (paths: ReadonlyArray<string>) => {
      if (settled) return;
      settled = true;
      stop();
      resolve(paths);
    };
    const handle = (snapshot: TransferSnapshot) => {
      if (snapshot.transferId !== transferId) return;
      if (completed(snapshot.state)) {
        finish(snapshot.published.map((item) => item.destinationPath));
      } else if (["failed", "cancelled", "expired"].includes(snapshot.state)) {
        toastManager.add({
          type: "error",
          title: "Terminal upload failed",
          description: snapshot.reason ?? "The files were not staged.",
        });
        finish([]);
      }
    };
    const stop = client.subscribe(handle, {
      onError: (error) => {
        toastManager.add({
          type: "error",
          title: "Unable to monitor terminal upload",
          description: error instanceof Error ? error.message : "Transfer status is unavailable.",
        });
        finish([]);
      },
    });
    void client
      .list()
      .then((items) => {
        const current = items.find((item) => item.transferId === transferId);
        if (current) handle(current);
      })
      .catch(() => undefined);
  });
}
