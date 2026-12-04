import { ipcRenderer } from "electron";
import type { DesktopBridge } from "@bigbud/contracts/server/ipc.ts";
import { transferIpcChannels } from "./transferChannels";

export function createFinderPromisePreload(): Pick<
  DesktopBridge,
  "transferBeginFinderDrop" | "transferFinishFinderDrop"
> {
  if (process.platform !== "darwin") return {};
  let gesture: { name: string; at: number } | undefined;
  document.addEventListener(
    "dragstart",
    (event) => {
      if (!event.isTrusted) return;
      const name =
        event.target instanceof HTMLElement
          ? event.target.closest<HTMLElement>("[data-finder-promise-name]")?.dataset
              .finderPromiseName
          : undefined;
      gesture = name ? { name, at: performance.now() } : undefined;
    },
    true,
  );
  document.addEventListener(
    "dragend",
    () => {
      gesture = undefined;
    },
    true,
  );
  return {
    transferBeginFinderDrop(targetId, name, kind) {
      const current = gesture;
      gesture = undefined;
      if (!current || current.name !== name || performance.now() - current.at > 1000)
        return Promise.reject(new Error("Drag a remote file or folder from the Files panel."));
      return ipcRenderer.invoke(transferIpcChannels.beginFinderDrop, targetId, name, kind);
    },
    transferFinishFinderDrop: (id, assertion) =>
      ipcRenderer.invoke(transferIpcChannels.finishFinderDrop, id, assertion),
  };
}
