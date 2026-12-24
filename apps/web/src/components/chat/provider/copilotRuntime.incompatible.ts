import { INCOMPATIBLE_COPILOT_MESSAGE } from "@bigbud/contracts/server/copilotRuntime";
import { toastManager } from "../../ui/toast";

/** One slot for every incompatible-Copilot notice, so the send guard and the provider coordinator never stack two. */
export const COPILOT_INCOMPATIBLE_TOAST_ID = "copilot-runtime-incompatible";
export const INCOMPATIBLE_COPILOT_TITLE = "This Copilot version doesn't work with bigbud";

/** Shows (or refreshes) the shared incompatible-Copilot warning; the action appears only with a settings route. */
export function showIncompatibleCopilotToast(openSettings?: () => void) {
  return toastManager.add({
    id: COPILOT_INCOMPATIBLE_TOAST_ID,
    type: "warning",
    title: INCOMPATIBLE_COPILOT_TITLE,
    description: INCOMPATIBLE_COPILOT_MESSAGE,
    data: { hideCopyButton: true },
    ...(openSettings
      ? { actionProps: { children: "Open Copilot settings", onClick: openSettings } }
      : {}),
  });
}
