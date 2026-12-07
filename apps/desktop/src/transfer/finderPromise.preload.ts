import { ipcRenderer } from "electron";
import type { DesktopBridge } from "@bigbud/contracts/server/ipc.ts";
import { transferIpcChannels } from "./transferChannels";

/** What Electron puts before a handler's message when `ipcRenderer.invoke` rejects. */
const IPC_INVOKE_PREFIX = /^Error invoking remote method '[^']*': (?:\w*Error: )?/u;

/** The main process's own message, without Electron's invoke prefix, so a toast shows just it. */
export function withoutIpcInvokePrefix(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  const message = error.message.replace(IPC_INVOKE_PREFIX, "");
  return message === error.message ? error : new Error(message);
}

function invoke(channel: string, ...args: unknown[]) {
  return ipcRenderer.invoke(channel, ...args).catch((error: unknown) => {
    throw withoutIpcInvokePrefix(error);
  });
}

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
    transferBeginFinderDrop(targetId, name, kind, inApp) {
      const current = gesture;
      gesture = undefined;
      if (!current || current.name !== name || performance.now() - current.at > 1000)
        return Promise.reject(new Error("Drag a remote file or folder from the Files panel."));
      return invoke(transferIpcChannels.beginFinderDrop, targetId, name, kind, inApp);
    },
    transferFinishFinderDrop: (id, assertion) =>
      invoke(transferIpcChannels.finishFinderDrop, id, assertion),
  };
}
