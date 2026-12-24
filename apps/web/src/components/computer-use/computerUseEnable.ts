import type { QueryClient } from "@tanstack/react-query";
import type { DesktopComputerUseBridge, DesktopComputerUseRuntimeStatus } from "@bigbud/contracts";
import type { UnifiedSettings } from "@bigbud/contracts/settings";
import { decideComputerUseDriver } from "@bigbud/shared/cua-driver/settingsDecision";

import {
  ComputerUseOperationBusyError,
  computerUseInstallOutcomeToast,
  invalidateDesktopComputerUseQueries,
  readPairedComputerUseState,
  runComputerUseOperation,
} from "../../lib/desktopComputerUseOperations";
import {
  setDesktopComputerUsePermissionsQueryData,
  setDesktopComputerUseStatusQueryData,
} from "../../lib/desktopComputerUseReactQuery";
import { computerUseDriverReasonCopy } from "../settings/ComputerUseDriverSettingsRow.logic";
import { toastManager } from "../ui/toast";
import {
  getComputerUsePermissionsToastDescription,
  getComputerUsePermissionsToastTitle,
} from "./computerUsePlatformCopy";
import { normalizeComputerUsePermissionMessage } from "./computerUsePermissionMessage";

interface EnableComputerUseOptions {
  readonly queryClient: QueryClient;
  readonly updateSettings: (patch: Partial<UnifiedSettings>) => void;
  readonly closePrompt?: () => void;
}

/** Incremented by every disable; a setup started under an older epoch stops at its next step. */
let enableEpoch = 0;

export function disableComputerUse(
  updateSettings: (patch: Partial<UnifiedSettings>) => void,
): void {
  enableEpoch += 1;
  updateSettings({ computerUseEnabled: false });
}

const OPEN_SETTINGS = "Open Settings › AI › Computer Use to finish setup.";

export function enableComputerUseInBackground(options: EnableComputerUseOptions): void {
  options.updateSettings({ computerUseEnabled: true });
  options.closePrompt?.();
  void ensureComputerUseReady(options);
}

/**
 * Enable may install a confirmed missing runtime or repair the same version, through the
 * guarded bridge only. It never updates (Settings asks for confirmation), never repeats a
 * mutation, and reports success only for a paired, automation-ready read.
 */
async function setUpRuntime(
  bridge: DesktopComputerUseBridge,
  status: DesktopComputerUseRuntimeStatus,
  queryClient: QueryClient,
): Promise<DesktopComputerUseRuntimeStatus | null> {
  const operation = status.permittedOperation;
  if (operation !== "install" && operation !== "repair") {
    // The current driver keeps working; enabling never updates it (Settings confirms that).
    if (operation === "update") {
      toastManager.add({
        type: "info",
        title: "Computer Use driver update available",
        description: `Update the driver from Settings when convenient. ${OPEN_SETTINGS}`,
      });
    }
    return status;
  }
  const progress = toastManager.add({
    type: "loading",
    title: "Setting up Computer Use",
    description: "bigbud is preparing desktop automation in the background.",
  });
  try {
    const result = await bridge.installComputerUseRuntime({
      intent: operation,
      expectedSelectionRevision: status.selectionRevision ?? "",
    });
    setDesktopComputerUseStatusQueryData(queryClient, result.status);
    if (result.outcome !== "applied" || !result.ok) {
      // Cancelled or unchanged (another operation won, or the selection moved) stay silent.
      const toast = computerUseInstallOutcomeToast(result, (current) =>
        computerUseDriverReasonCopy(current.reasonCode),
      );
      if (toast) toastManager.add(toast);
      return null;
    }
    return result.status;
  } finally {
    toastManager.close(progress);
  }
}

async function ensureComputerUseReady(options: EnableComputerUseOptions): Promise<void> {
  const { queryClient } = options;
  const epoch = enableEpoch;
  const isEnabled = () => epoch === enableEpoch;
  const bridge = window.desktopBridge;
  const platform = typeof navigator === "undefined" ? "" : navigator.platform;
  if (!bridge) return;

  try {
    await runComputerUseOperation("setup", async () => {
      const initial = await bridge.getComputerUseRuntimeStatus();
      setDesktopComputerUseStatusQueryData(queryClient, initial);
      if (initial.guardedInstall !== true) {
        toastManager.add({
          type: "warning",
          title: "Computer Use needs attention",
          description: OPEN_SETTINGS,
        });
        return;
      }
      const runtime = await setUpRuntime(bridge, initial, queryClient);
      if (!runtime || !isEnabled()) return;
      if (
        !runtime.ready &&
        runtime.reasonCode !== "access-needed" &&
        runtime.state !== "degraded"
      ) {
        toastManager.add({
          type: "error",
          title: "Computer Use driver is not ready",
          description: computerUseDriverReasonCopy(runtime.reasonCode) ?? OPEN_SETTINGS,
        });
        return;
      }

      const requested = await bridge.requestComputerUsePermissions();
      setDesktopComputerUsePermissionsQueryData(queryClient, requested);
      if (!isEnabled()) return;
      const paired = await readPairedComputerUseState(bridge, queryClient);
      const decision = decideComputerUseDriver({
        status: paired.status,
        permissions: paired.permissions,
        enabled: isEnabled(),
        loading: false,
        operationPending: false,
      });
      if (decision.automationReady) {
        toastManager.add({
          type: "success",
          title: "Computer Use enabled",
          description: "Desktop automation is ready to use.",
        });
        return;
      }
      toastManager.add({
        type: "warning",
        title: getComputerUsePermissionsToastTitle(platform),
        description: requested.message
          ? normalizeComputerUsePermissionMessage(requested.message)
          : getComputerUsePermissionsToastDescription(platform),
      });
    });
  } catch (error) {
    toastManager.add(
      error instanceof ComputerUseOperationBusyError
        ? {
            type: "info",
            title: "Computer Use is busy",
            description: "Another Computer Use operation is running.",
          }
        : {
            type: "error",
            title: "Computer Use setup failed",
            description: `Computer Use could not be enabled. ${OPEN_SETTINGS}`,
          },
    );
  } finally {
    invalidateDesktopComputerUseQueries(queryClient);
  }
}
