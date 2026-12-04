import { getWsRpcClient } from "../../rpc/wsRpcClient";
import { toastManager } from "../ui/toast";

export async function removeHostTransferFiles(targetId: string) {
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  if (!bridge) {
    toastManager.add({
      type: "warning",
      title: "Transfer cleanup needs the desktop app",
      description: "Open bigbud on this computer to remove transfer staging files.",
    });
    return;
  }
  try {
    const grant = await bridge.transferGrantRemoveHostFiles(targetId);
    if (!grant) return;
    await getWsRpcClient().transfers.removeTransferFiles({ targetId, grant });
    toastManager.add({
      type: "success",
      title: "Removed bigbud transfer files",
      description: `Transfer staging files on ${targetId} were removed.`,
    });
  } catch (error) {
    toastManager.add({
      type: "error",
      title: "Unable to remove bigbud transfer files",
      description:
        error instanceof Error ? error.message : "The server refused the cleanup request.",
    });
  }
}
