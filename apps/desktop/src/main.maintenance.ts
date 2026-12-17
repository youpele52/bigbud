import type { MaintenanceObservation } from "@bigbud/contracts/server/maintenance.transport.ts";
import { maintenanceStop } from "@bigbud/shared/maintenance.stop";
import { maintenanceAuthority } from "./backend/maintenance.authority";
import { downloadObserver, updateOutbox } from "./backend/maintenance.outbox";
import { createMaintenanceEvidenceStore } from "./backend/maintenance.evidence";
import { resolveDesktopUpdaterChannelPolicy } from "./updater/updaterChannelPolicy";
import { app, net, powerMonitor, safeStorage } from "electron";
import { join } from "node:path";
import * as Schema from "effect/Schema";
import { MaintenanceInput } from "@bigbud/contracts/server/maintenance.ts";
import { authorizedHandle } from "./window/ipcAuthorization";
import {
  configureMaintenanceChild,
  deliverObservation,
  maintenanceControl,
  maintenanceRequest,
} from "./backend/maintenance.child";
import {
  observeDownload,
  checkForUpdates,
  downloadAvailableUpdate,
  getUpdateState,
} from "./updater/autoUpdater";
import {
  reconcileDesktopUpdateLaunchReceipt,
  reportDesktopUpdateLaunchReceipt,
  type QuietUpdateInstallDeps,
} from "./updater/autoUpdater.quietInstall";

export function registerMaintenance(
  stateDir: string,
  continueQuit: () => void,
): QuietUpdateInstallDeps {
  const writesStopped = maintenanceStop(stateDir);
  const authority = maintenanceAuthority();
  let allowedUntil = 0;
  let operationId = "";
  let version: string | null = null;
  let launched = false;
  const isWithinWindow = () => {
    const state = getUpdateState();
    return (
      !writesStopped() &&
      allowedUntil > Date.now() &&
      version !== null &&
      state.downloadedVersion === version &&
      state.enabled &&
      (state.platform === "linux" || state.isCodeSigned)
    );
  };
  authorizedHandle("desktop:maintenance", ["main"], async (event, input: unknown) => {
    if (!Schema.is(MaintenanceInput)(input)) return null;
    if (input.action !== "snapshot" && !event.sender.isFocused()) return null;
    if (["settings", "toggle", "toggleChecks", "skip"].includes(input.action)) allowedUntil = 0;
    return authority.request(event.sender, input, (nonce) => maintenanceRequest(input, nonce));
  });
  let downloadId: string | undefined;
  const outbox = updateOutbox(stateDir, deliverObservation);
  const evidence = createMaintenanceEvidenceStore(stateDir, safeStorage, app.getPath("userData"));
  const handleEvidence = async (
    command: import("@bigbud/contracts/server/maintenance.transport.ts").MaintenanceEvidenceCommand,
  ) => {
    try {
      switch (command.type) {
        case "put":
          evidence.put(command.record);
          return { ok: true } as const;
        case "get":
          return { ok: true, record: evidence.get(command.ownerId, command.incidentId) } as const;
        case "close":
          evidence.close(command.ownerId, command.incidentId, command.closedAt);
          return { ok: true } as const;
        case "purge":
          await evidence.purge(command.ownerId);
          return { ok: true } as const;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      const code = message.includes("immutable")
        ? "immutable"
        : message.includes("expired")
          ? "expired"
          : message.includes("invalid")
            ? "invalid"
            : "unavailable";
      return { ok: false, code } as const;
    }
  };
  const observe = downloadObserver(outbox, () => net.isOnline());
  let lastDownload: MaintenanceObservation | undefined;
  observeDownload((state) => {
    const item = observe(state, downloadId);
    if (item) lastDownload = item;
  });
  configureMaintenanceChild({
    replay: () => {
      void outbox.flush().catch(() => console.warn("Update journal unavailable."));
    },
    facts: () => {
      const { message: _, ...state } = getUpdateState();
      return {
        state,
        online: net.isOnline(),
        battery: powerMonitor.isOnBatteryPower(),
        metered: null,
        lastDownload,
        policyGeneration: authority.current(),
      };
    },
    async run(command) {
      const state = getUpdateState();
      if (command.action === "confirm-presentation")
        return command.until > Date.now() && authority.confirm(command.operationId);
      if (command.action === "deny-quit") {
        allowedUntil = 0;
        return true;
      }
      if (!state.enabled || command.until <= Date.now()) return false;
      if (command.action === "check") return checkForUpdates("maintenance");
      if (writesStopped() || !authority.permits(command.policyGeneration)) return false;
      if (command.action === "allow-quit") {
        if (!command.operationId || command.version !== state.downloadedVersion) return false;
        operationId = command.operationId;
        version = command.version;
        allowedUntil = Math.min(command.until, Date.now() + 60_000);
        return isWithinWindow();
      }
      if (
        command.action !== "download" ||
        state.availableVersion !== command.version ||
        !net.isOnline()
      )
        return false;
      lastDownload = undefined;
      downloadId = command.operationId;
      try {
        return (await downloadAvailableUpdate()).accepted;
      } finally {
        downloadId = undefined;
      }
    },
    evidence: handleEvidence,
    connected() {
      const ready = launched
        ? Promise.resolve(null)
        : reconcileDesktopUpdateLaunchReceipt(app.getVersion());
      launched = true;
      void ready
        .then(() => reportDesktopUpdateLaunchReceipt())
        .catch(() => console.warn("Update receipt pending"));
    },
  });
  return {
    isAuthorized: isWithinWindow,
    getReceiptContext: () =>
      operationId
        ? {
            operationId,
            channel: resolveDesktopUpdaterChannelPolicy(app.getVersion()).releaseChannel,
          }
        : null,
    receiptPath: join(stateDir, "maintenance-desktop-receipt.json"),
    isWithinWindow,
    async reserveIdle() {
      if (!isWithinWindow() || !(await maintenanceControl("reserve"))) return null;
      return () => {
        void maintenanceControl("release");
      };
    },
    continueQuit,
    async reportReceipt(receipt) {
      if (
        !(await maintenanceControl("receipt", {
          id: receipt.id,
          operationId: receipt.operationId,
          channel: receipt.channel,
          version: receipt.expectedVersion,
          installed: receipt.outcome === "installed",
        }))
      )
        throw new Error("Desktop update receipt not yet recorded");
    },
  };
}
