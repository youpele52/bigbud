import type { NativeApi } from "@bigbud/contracts";
import { readNativeApi } from "../../../rpc/nativeApi";
import { requestCopilotSetup } from "../../../hooks/useCopilotRuntime";
import { toastManager } from "../../ui/toast";
import { showIncompatibleCopilotToast } from "./copilotRuntime.incompatible";

/**
 * Recheck before selection/send, before any composer reset, thread creation, or turn dispatch.
 * A missing runtime opens the setup prompt; an incompatible one only warns, with an action to
 * `openSettings` when the caller has a provider settings route.
 */
export async function ensureCopilotRuntimeForChat(
  api: NativeApi | undefined = readNativeApi() ?? undefined,
  openSettings?: () => void,
): Promise<boolean> {
  if (!api?.server.copilotRuntime) return true; // Compatibility with older connected servers.
  try {
    const status = await api.server.copilotRuntime({ action: "status" });
    if (status.available) {
      // Absent or "unknown" compatibility means not yet checked; treat it as compatible.
      if (status.compatibility !== "incompatible") return true;
      showIncompatibleCopilotToast(openSettings);
      return false;
    }
    requestCopilotSetup();
  } catch (error) {
    toastManager.add({
      type: "error",
      title: "Could not check Copilot CLI",
      description: error instanceof Error ? error.message : String(error),
    });
  }
  return false;
}
